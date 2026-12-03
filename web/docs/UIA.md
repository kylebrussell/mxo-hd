# .uia UI layouts and the client's own HUD

**Result: the `.uia` format is decoded, all 228 files of the 7.6005 install parse to the last byte, and the HUD in
`play.html` now uses the client's own layouts and UI art.** Every panel is still driven by live server traffic. The
Stage 5 CSS HUD stays as the fallback and behind `?hud=css`.

**Stage 7 (UI polish):**
- The HUD text is drawn in the client's own `.ffa` bitmap fonts (13 of 13 decoded).
- Windows are anchored by the layouts' own SnapTo fields (0x04c/0x050, identified here) and scaled by the page's single `--mxo-ui-scale`.
- An options window hosts the graphics panel.
- Experience pips, chevrons, the second hotbar row, the buddy list, chat streams and the lag meter are bound to server data.
- The UI art is cached locally: 1.1–1.6 s of decoding becomes 0.1–0.16 s.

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

## HUD Edit Mode

Open **HUD Layout** from the HUD or **Edit HUD Layout** in Options. F7 is
the default shortcut and can be reassigned in Key Bindings. Drag the named
frame grips with a mouse or touch. The frame list also reaches closed or
hidden frames. Resize handles appear on layouts with a resize widget.
Set scale and opacity, hide a frame, or reset it from the editor. Grid
and edge snap can be used separately. The in-game gamepad focus ring
reaches the editor via Menu Navigation, with buttons for switching
frames and making small position and size changes.

Layout profiles save positions (including the stock SnapTo anchors),
appearance, sizes, and snapping preferences per browser. Save, load,
rename, duplicate or delete a profile in the editor. Use **Layout JSON**
to download a profile or import it from a file or pasted text. Reset to
client layout restores the active layout while retaining saved profiles.
Version 2 preferences migrate the positions and chat settings from v1.

For review without an install or server, start Vite on a spare port
and open `hud.html?hud=css&scale=1`. Remove `hud=css` to review with
the install's .uia layouts. At phone width, collapse the editor to
uncover any frame beneath it.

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
| 0x04c / 0x050 | `SnapTo_TopLeft` / `SnapTo_BottomRight` (`UIA_SNAP`): the parent point each corner keeps its distance to when the parent (the screen, for a root) changes size. See "Placement" | Property names from client.dll (`cuiwidgetmanager.cpp`; the saved UI state writes `<SnapTo loc="%i"/>`). Values checked against where all 7,138 widgets sit (`tools/probe-anchor.ts pair`) |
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
- **High** for SnapTo (0x04c/0x050) as an enum of parent points: every root's value matches where the retail client draws it (Player 10 top-right, Target 9 top-left, ToolBar 7 top-centre, Chat 11 bottom-left, Map/Tabs/LagMeter 12 bottom-right, Compass 8 bottom-centre, dialogs 13 centre). Values 1 and 3 never occur and are inferred.
- **Not identified:** the per-class parameter words beyond the slider range, and the gutters (0x14–0x20).

## UI art and fonts

- **Textures:**
  - `resource/interface/GUI/textures/*.txa` are packed in `interface_interlock_materials.pkb`. They're the existing `.txa` format, CPU-decoded by `src/ui/install/pixels.ts`.
  - The HUD's atlases are `_ingame_menus03` (player/target/close buttons), `_v2_buttons`/`_v2_buttons2` (frames, buttons), `_v3_toolbar`, `_v2_compass_ring`, `abl_frame*` and `_Circuitboard`.
  - `src/ui/uia/art.ts` decodes each texture once into a canvas and hands it to the DOM as a `blob:` URL (memory only).
  - RGB tints are pre-multiplied on a canvas; alpha fades use opacity or a CSS mask gradient.
- **Fonts:** `resource/fonts/**/*.ffa` are bitmap fonts, decoded by `src/formats/ffa.ts` and drawn by `src/ui/uia/font.ts`. See ".ffa bitmap fonts" below.
- **Art cache:**
  - Decoded textures are kept as PNGs in this browser's OPFS derived-data cache (`src/cache/opfs.ts`). The cache is keyed by the install's rezmap fingerprint; each texture's key is `uiart1-<rid>`.
  - A later load reads the PNG back as an `ImageBitmap` instead of decoding BC/ARGB on the CPU.
  - `?nocache` bypasses the cache.

**Where the rids come from:**
- Packed `.uia` records in `rezmap.ltb` don't carry paths. `rezmap.lta` (the text twin, 10 MB) does, and the probe uses it.
- The HUD uses fixed rids for its 21 layouts (`HUD_LAYOUTS` in `src/ui/uia/hud.ts`), as Stage 5 does for `stringtable_client`.
- Each layout is checked by its expected root widget name when it loads.

## .ffa bitmap fonts (`src/formats/ffa.ts`)

**Result:**
- All 13 `.ffa` files of the install parse to the last byte (`npx vite-node tools/probe-ffa.ts cover`).
- Every glyph rect lies inside its `_000.txa` page.
- 0 ink pixels fall outside the rects in 7 fonts. In the other 6, a 1 px anti-alias bleed lands in the page's 2 px gutter, so the renderer copies glyphs with a 1 px margin.

| Font | Size / line | Glyphs | Mapped codes | Page | Ink outside rects |
|---|---|---|---|---|---|
| FranklinGothic/frankgoth_tiny | 9 / 12 | 189 | 657 | 256² BC2 | 0 |
| FranklinGothic/frankgoth_small | 10 / 15 | 189 | 657 | 256² BC2 | 10 px (cedillas, 1 px below) |
| FranklinGothic/frankgoth_medium | 12 / 17 | 189 | 657 | 256² BC2 | 74 px (1 px left/right) |
| FranklinGothic/frankgoth_large | 13 / 18 | 189 | 657 | 256² BC2 | 8 px |
| FranklinGothicMedium/fgm10, fgm12 | 10 / 12, 11 / 14 | 189 | 658 | 256² | 351 / 293 px (1 px right) |
| courier_bd_11pt / 13pt / 16pt | 8–11 / 13–19 | 189 | 1,258 | 256² | 0 |
| console_lucida11, perf_counter | 8–9 / 12 | 95 / 94 | 663 | 256×128, 128² | 0 |
| default_font | 16 / 21 | 189 | 1,440 | 256² | 0 |
| matrix | 52 / 43 | 44 | 70 (a–z folded to A–Z) | 256² | 0 |

**Layout:**

| Offset | Field |
|---|---|
| 0x00 | `u8` 0/1, `u8` 0, `u8` 1, `u8` **space advance** (px; the space has no glyph) |
| 0x04 | 2 × `u16` 0x100 or 0x80 (8.8 fixed? not used) |
| 0x08 | `u16` **size**, `u16` **line height** (= the glyph cell height), `u16` first glyph code (0x21), `u16` ?, `i32` −1 |
| 0x14 | 1024 × `u32`: stale editor heap pointers, non-zero for exactly the pages present below |
| 0x1014 | **Character map:** 256 pages × (`u8` present; then 256 × `u16` = the code a character is drawn as). Mostly the identity; U+2013/2014 fold to '-', and matrix.ffa folds a–z to A–Z |
| then | **Glyphs:** 256 pages × (`u8` present; then 256 × (`u8` present; then 8 bytes: `u8` 0, `u8` stale, `u8` **width**, `u8` 0, `u16` **x**, `u16` **y**)) |
| last | `u8`: close to the baseline (11 for frankgoth_small, whose 'H' ends at row 13). Not used |

**What the format doesn't have:**
- No kerning and no per-glyph bearings: glyph rects are tight ink boxes, packed 2 px apart with rows `line + 2` apart.
- Text is set 1 px apart (`FFA_TRACKING`). This matches the chat spacing in the retail screenshots.
- The stale byte before the width changes in runs (0x44, 0x85, 0xbe …) with no relation to glyph shape, like the editor's other leftovers.

**Confidence:**
- **High** for the container, the map, the glyph rects (all checked against the pages) and the space advance.
- **Medium** for the 1 px tracking.
- **Low** for the last byte, which isn't used.

**Rendering (`src/ui/uia/font.ts`):**
- The .uia font class picks the face: 1 tiny, 0 small, 2 medium, 3 large → `frankgoth_*`.
- Each text is a `<canvas>` whose backing store matches the device pixels it covers (design size × `--mxo-ui-scale` × devicePixelRatio).
- Glyphs are copied from the page pre-scaled by the largest whole factor n ≤ that scale, using nearest-neighbour. Any remaining fraction is bilinear ("sharp bilinear"). The result is exact pixels at 1×, 2× and 3×, and the least blur in between.
- Colours come from the widget's colormap style or `{c:RRGGBB}` markup; `{b}` is a 1 px double strike.
- Lines wrap at the box width for boxes of about two lines or more (e.g. `Target_Label_Name`, 28 px), and at the container width for list and chat lines.
- A screen-reader copy of every text stays in the DOM (`.uia-sr`).
- The system font remains the fallback: the "Client bitmap fonts" option, a missing font, or `?hud=css`.
- Text inputs (chat, invite, buddy) stay in the system font, because a caret over canvas glyphs would not line up.

## The HUD (`src/ui/uia/*`)

```
src/formats/uia.ts      parseUia(bytes) → {width, height, roots, widgets}; UIA_CLASS, UIA_FONT
src/ui/install/colormap.ts   colormap.xml
src/ui/core.ts          HudCore: HudState + GameData + RPC actions (shared by both views)
src/ui/css.ts           the Stage 5 CSS view (fallback, ?hud=css)
src/formats/ffa.ts      parseFfa(bytes) → {size, lineHeight, spaceWidth, map, glyphs}; ffaGlyph / ffaAdvance / ffaMeasure
src/ui/uia/art.ts       UiArt: texture rid → decoded canvas → blob URL (OPFS-cached as PNG); tints; spriteStyle()
src/ui/uia/font.ts      UiFonts (the four FranklinGothic .ffa + pages), BitmapText (canvas text, sharp-bilinear), layoutText
src/ui/uia/render.ts    UiaView: widget tree → DOM (states, nine-slice, progress, slider, text, flip-books);
                        resize() by SnapTo corners; bindScroll() drives a layout Slider from a list
src/ui/uia/hud.ts       loadHudLayouts() + mountUiaHud(): placement, the panels, their data bindings, the options window
src/ui/prefs.ts         per-browser preferences (window positions, options, chat streams); uiScale() / onUiScaleChange()
src/ui/social.ts        buddy list (80 d6/da, 80 d7/de/df/db), the 81 4d latency echo, the level thresholds
src/ui/index.ts         mountHud(): CSS view first, then swaps to the uia view once the install's layouts load
hud.html + src/hud-preview.ts   dev page: the HUD over the install with synthetic data and no server
```

**Panels and their layouts.** Data is the same `HudCore` state as the CSS view, so it's live server traffic only:

| Panel | Layout (root) | Bound widgets |
|---|---|---|
| Vitals | Player.uia (`Player_Window`) | Name, level, the two-part health and IS bars (filled/empty halves resized to the value), and Respawn on death. The numbers show on hover; retail shows the bars alone. **Experience:** `Exp_1..10` light one per tenth of the level, and `Player_Progress_Experience` fills within the tenth. Both come from the `80 e5` total exp and the level thresholds of `PlayerProgression.cs` (`src/ui/social.ts`). **Conditions:** `BuffHud_CondFlag_List` under the window shows one state icon per own ConditionStateFlags bit (`src/ui/uia/conditions.ts`: client.dll's ST_* bits paired with `resource/interface/icons/states/*.txa`; PvP, stealth, crash and event-slot bits have none) |
| Target | Target.uia (`Target_Window` and the three chevrons, top-left as in retail) | Name (two lines), level, health `Progress`, nearby list (Tab / click). **Chevrons:** from the NPC's `NPCRank` view attribute (1 boss, 2 tough, 3 weakling) as client.dll's level-and-rank setter (0x62101110) shows them: three for a boss, two for tough, one for a weakling, none otherwise (`src/ui/uia/target-rank.ts`, `?e2e=target`). **Conditions:** `Target_CondFlag_List` shows the target's ConditionStateFlags the same way (from the world's view parser: the server sends them with a view's state part); the nearby list sits below it |
| Ability bar | ToolBar.uia (`ToolBar_Background`, both rows) | `Button_Item1..10` and `_alt` hold the loaded abilities by slot, ten per pane. Previous/Next step the pane (`Text_ToolBar_Pane` 1–10); the second row shows the next pane. Icons come from the GOB; click to cast (`80 b9`); cooldown digits; 1–0 cast from the first row. Empty slots show the client's scanline flip-book |
| Cast bar | Casting.uia | `Casting_Bar` fill and `Casting_Text` while `80 ac` runs |
| Chat | Chat_Text.uia (`Chat_Window_Main`, the retail chat); Chat_Toolbar.uia when minimised | Title "System / {channel}". System lines go in `Chat_SystemList_Anchor` and chat in `Chat_List_Anchor`; the Chat Options' Streams setting picks each stream's list. The "Area>" prompt shows the send channel; `/team`, `/crew`, `/faction` and `/area` switch it. The layout's sliders scroll the lists. The window resizes by its `RzBR` grip, and its children follow their SnapTo corners. Team invites and broadcasts show in `Chat_Popup_BG`. **Line colours** per channel as client.dll's chat colour table (0x629e2430, `src/ui/uia/chat-colors.ts`): Area, Tell (`Text_Chat_Directed_Matrix`), Crew, Faction, System from their `Text_Chat_*` entries, and Team from `Text_Mission_Team` (the install has no `Text_Chat_Team`). Minimised, `ChatToolbar_FXChat` pulses on new lines. **Scrollback** as client.dll's cvar ChatScrollBackLines (100, 0x627bee00): each pane keeps its newest 100 lines and drops the oldest after a line is added (0x62068a84), a reader scrolled up keeps the same lines in view; the HUD state's chat model is a History ring of both panes' worth (200 lines, `src/ui/chat-cap.ts`; `length` still counts every line, so marks and `slice(mark)` work as before), the CSS view's chat list keeps 100 too (`?e2e=chatcap`) |
| Buddy list | Chat_BuddyList.uia (the Community button) | The stock tree (Online / Offline / Ignore) from `80 d7` / `80 de` / `80 df` / `80 db` and `80 e1` / `80 e3`; right-click PopupMenu.uia (Tell, Ignore / Un-Ignore, Remove); double-click to tell; the client's own result and presence lines (`src/ui/parity/buddy-list.ts`). Adding is `/friend` |
| PDA message box | PDAMessageBox.uia (`MB_BG`) | The server's `81 8c` messages with PDA set (the level-up advice), as client.dll's 81 8c handler (0x6217e1e0) and PDA box (0x620e7ce0) show them: title "SYSTEM MESSAGES" (0x01000225), the message string in `MB_Text`, Close shows the next queued one; timeout text, modal indicator and OK/Yes/No hidden (`src/ui/parity/pda-box.ts`, `?e2e=pda`). Transient-only messages belong to the compass popup |
| Chat options | Chat_Options.uia (the window client.dll opens; it never loads Chat_Streams.uia), rows from ChatStreamListItem.uia, ColorOptionListItem.uia and ChatOptionListItem.uia; ColorPick.uia | Colors, Streams and Options tabs (PARITY-GAPS #14, `src/ui/parity/chat-options.ts`). Streams: one row per stream (Area, Team, Crew, Faction, Tells, System, Abilities, Broadcasts) with a subscribe check and its panel (System or Text), "(none)" when you're not in that team, crew or faction, and the active-channel dropdown. Colors: each chat channel but Admin, its swatch opens ColorPick.uia (Red, Green, Blue); the colour replaces the colormap entry for chat lines. Options: the client's eight checks (disabled in the web) and the chat font size (frankgoth tiny / small / medium / large). Accept and Default (the tab you are on); saved per browser |
| Lag meter, options | LagMeter.uia, Tabs.uia | `Lag` fills with the round trip of the `81 4d` echo, sent every 3 s (browser → proxy → server → back). `Tab_Button_Options` (or O) opens the options window |
| Inventory | Inventory.uia | `Inventory_List` 4×4 cells per bag (`Inventory_Option_Bag1..6`, 16 slots each), select/move (`65`), double-click or the button to use (`80 c6`). `Inventory_ShortName`, `Inventory_Info_Label` "Information: %U" |
| Missions | MissionSelection.uia / MissionStatus.uia (`Msn_Base`) | Contact name, offers in `Msn_Tree_Missions`, briefing in `Msn_Label_Details`, Accept (`80 9b`); once active, the title and Objectives/Status/Log tabs |
| Team / crew | MiniGroup.uia, Crew.uia | Team title and members, invite box (`80 8c`), Accept/Decline (`6f`), Leave. Crew name and members (`80 86`) |
| Map | Map.uia (`Map_Base`) | The district page (atlas.xml) drawn in `Map_Image_BG` with you, entities and mission locations. Zoom in/out, coordinates toggle. **Labels** as client.dll's map refresh (0x620cd8d0, `src/ui/uia/map-labels.ts`, `?e2e=map`): `Map_Label_Location` is one name, the neighbourhood you're in else the district (0x6211bb40); `Map_Label_Coords` is the client string 0x60000009 "X: %I  Y: %I  Z: %I" with the position / 100 (`(int)(v * 0.01f + 0.5f)`); the raw position stays in its tooltip |
| Character | Status_Common.uia + Status_Base.uia + Status_Passive.uia | Handle, name, level, experience, information, the five attributes with spent points, plus CQ/reputation/background in the character-render area. **Tabs** as client.dll's 0x620f1160: Base (`StBa`, view 0x1d) and the tab labelled Abilities (`StBo`, view 0x20 = Status_Passive.uia; the factory's jump table 0x62021a2c) switch the page; Combat (`StCo`, 0x1e) and the tab labelled Bonuses (`StPa`, 0x1f = Status_Bonuses.uia) stay disabled; Upgrade (`LUOp`, view 0x21) opens the Upgrade window. **Abilities page** (`src/ui/uia/status-passive.ts`, `?e2e=statustabs`, viewstatuspassive.cpp 0x620fb020): the loaded abilities in `StatusPassive_AbilityTree` under a node per discipline (the ability itself with IsDiscipline, else DisciplineBelongsTo; none for AbilityClass 1/2/5: 0x62519560), labelled "%s Abilities" (0xb2000013) or, when the discipline itself is not loaded, "%s Abilities Partial" (0xb2000015) in Text_List_Header; each row the ability's icon, its name in Text_Normal and "Level: %I" (0xb200004a) unless its AbilityRank is 2 (0x62515b20); its tooltip is the ability record in MouseText.uia |
| Abilities | InGame_Abilities.uia (`Frame`) | 133 known in the discipline area with Load/Unload (`80 ae`) and Use, the description pane (icon, name, level, text), loaded counter |
| Compass, toolbars | Compass.uia, Chat_Toolbar.uia | Ring rotates with the camera every frame (drawn into a canvas in Compass_BG, so its children stay upright); the centre shows the PvP plaque (Compass_PVP_Indicator) while the own PvP flag is on, else the mission plaque (Compass_Mission_Indicator) during a mission; Character/Mission/Chat/Comm buttons open windows |
| Loading screen | Splash.uia (`Background_Image`) | From choosing a character (and on every district load) until control, the client's own loading page (`src/ui/uia/loading-splash.ts`, `?e2e=loadingsplash`), as client.dll's splash view (viewsplash.cpp, view 0x31) shows it: the 1024x768 operator-room picture with the Matrix Online title, `Splash_Progress` (range 100, 0x620f0af0) and `Splash_Label` with the loader's stage strings: "Negotiating with Servers..." (0x32000006), "Loading World..." (0x32000005), "Creating RSI" (0x3a0000ac), "Starting World..." (0x32000007) ([0x6298b3a8] writes; 0x6216ba20 sets base + width x fraction). The web's stage segments are its own loader's milestones; client.dll's per-stage bases come from the world loader's segment table. Centred and fitted to the screen. Progress bars whose image blocks have no texture now draw their corner colours (Splash_Progress's blue fade) |
| Tooltips | MouseText.uia (`MT_Frame`) | Every tooltip in the uia HUD (the layouts' Tooltip_ID strings and any element with a `title`) is drawn in the client's cursor tooltip window instead of the browser's own box, as client.dll's cursor view does (viewcursor.cpp; `src/ui/uia/mouse-text.ts`, `?e2e=mousetext`). The tooltip record (0x62014030): title, description, statistics, mode, icon, quantity. The fill (0x6209f090): MT_Title unwrapped (mode 0), MT_Description and MT_Statistics wrapped at 256 under it, all 4 px right of MT_Image when there is an icon (else MT_Image hidden); MT_Frame = max(title, description, statistics) + 20 + image width (−4 without) by max(image, texts) + 12; MT_Quantity above a stack of 2. Mode 1 (the Force Combat / Free Fire slots, 0x62103a91 / 0x62103e3d) wraps at 130 / 167 and has no image. Placement (0x62099640): 16 right and 48 below the mouse, pulled left to fit, above the cursor past the bottom; it follows the mouse. Timing: cvar ToolTipDelay 0.66 s from the moment the widget under the mouse changes (0x620a7a40); while one shows the next shows at once if reached within 0.66 s. The ToolBar's ability slots and picker cells pass the stock record (FormatTooltip 0x621eea70: icon, name, "Level n/50" description, {c:DDE205} cost and re-use statistics, MouseOverTextAddition); a `title` changed while hovered refills the window (SetToolTip's `MCRf`). **Item slots** (Inventory bag and worn slots, Loot rows, Vendor rows, Central Storage; `src/ui/items/item-mousetext.ts`, `?e2e=itemtips`) pass the item record of FormatTooltip 0x621eea70: the name, the icon, the 0x621eea70 statistics lines (the ones InfoPanel.uia's Details shows), the stack size for a stackable item (IsAConsumable, a CodeFragment component or IsStackable, 0x625d9f90) shown as "x%I" (0xb2000057) in MT_Quantity and on MT_Image, and for an item that does not stack the stability ((flags >> 28) & 7) and purity ((flags >> 26) & 3) from the descriptor's top byte (0x621eedc1): MT_Stability drawn from its texture at the per-stability source rect (table 0x6209f8d0) and MT_Purity0..2 lit (7,58) or unlit (1,58) (0x6209f768). Not drawn: the rotating 3D item model (+0x34, 0x6200bdb0); the icon stands in for it |

**Placement (SnapTo):**
- **Top-left corner (0x04c):**
  - Every widget's `SnapTo_TopLeft` names the parent point its top-left keeps its distance to. For a root, the parent is the screen.
  - This is how the 800×600 layouts fit any screen, the same way the client fits them: Player stays flush top-right, the ToolBar top-centre, Chat bottom-left, Map bottom-right, and dialogs centred.
  - It matches the retail 1024×768 screenshots (`close-combat-shots/` in the notes folder).
- **Bottom-right corner (0x050):** `SnapTo_BottomRight` is used by resizable windows. `UiaView.resize()` and `snapRect()` lay out a resized window's children by both corners; the chat window uses this.
- **HUD scale:**
  - The page has a single `--mxo-ui-scale`, applied as CSS zoom on the `.mxo-hud` root. The graphics settings own it (`RenderSettings.uiScale`; 0 is automatic, which gives 1 up to about 1440 px of height and 2 at 2160).
  - The uia view reads it (`uiScale()`) and treats the screen as `innerWidth/scale × innerHeight/scale` design px.
  - It rounds each window to whole device pixels, and redraws its text when the scale, the window size or the device pixel ratio changes.
  - It's independent of the 3D render scale.
- **Moving windows:**
  - `Move` widgets drag their window, and a clicked window comes to the front.
  - On drop, the window is saved with the screen point it's now nearest (by thirds), as the client saves `<SnapTo loc>` with its `<Rect>`.
  - Windows always keep at least a grip on screen.
  - Status_Base is placed inside Status_Common and follows it.

**The options window** opens with `Tab_Button_Options` or O. It's a framed panel with two parts:
- the interface options: bitmap fonts on/off, the second hotbar row, reset windows, reset interface;
- the graphics panel, embedded (`SettingsPanel` with `embedded: true`, same `SettingsStore`). Its "HUD scale" slider sets `--mxo-ui-scale`.

Everything is saved per browser in localStorage (`mxo-web.hud.v1`, `src/ui/prefs.ts`).

**For other HUD components** (combat log, buff bar, damage numbers):
- `hud.addPanel(id, el, {rect, title?, frame?})` puts any element into the view that is showing. It follows the css → uia swap.
- In the uia view, a titled panel gets the client's nine-slice window frame (borrowed from `MiniObj_Frame`) and is draggable. The panel's `rect` is given in 800×600 design space.
- `hud.skin` (uia only) gives:
  - colormap colours (`Text_Chat_System_Combat_Dmg_Self` …);
  - the client's buttons;
  - any texture sprite by rid and source rect;
  - the font sizes;
  - `skin.text(el, text, {color, size, wrap, shadow})`, which writes text in the client's bitmap font. It's new and optional; it falls back to plain text when the fonts are off.
- `hud.onViewChange` reports the swap.
- `BuffsHud.uia` (`BuffHud_List`) is the client's own buff-bar slot (the combat buff bar sits at its rect); `Player.uia`'s `BuffHud_CondFlag_List` and `Target.uia`'s `Target_CondFlag_List` show conditions (`?e2e=conditions`).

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

## Stage 7 (UI polish) evidence

**Preview page** (`hud.html`): the HUD over the install with synthetic data and no server, in the built-in browser. Screenshots are in the notes folder `polishui-evidence/`, not in the repo:

| File | Shows |
|---|---|
| `00-ffa-atlas-*-rects-x4.png` | Glyph pages with the decoded glyph rects outlined (frankgoth_small, fgm10) |
| `01-chat-bitmap-font-crop-1to1.png` | Chat_Text in the client's bitmap font at scale 1, 1:1. Compare `close-combat-shots/a2.png` (retail) |
| `02-preview-800x600-scale1-retail-layout.jpg` | 800×600: Target top-left with 2 chevrons, both toolbar rows, Player top-right, Chat_Text bottom-left, Compass, Tabs, LagMeter. It matches the retail layout |
| `03-options-window-embedded-graphics-panel.jpg` | Options (O / Tabs button): interface options and the embedded graphics panel |
| `04-1920x1080-hudscale-1.5.jpg`, `07-1366x768-laptop-auto-scale1.jpg`, `08-2560x1080-21x9-auto.jpg`, `09-3840x2160-4k-auto-scale2.jpg` | Anchoring at 16:9, 21:9, laptop and 4K (automatic scale 2) |
| `05-chat-streams-window-slider-art-scroll.jpg`, `06-chat-resized-360x300-buddylist-streams.jpg` | Chat_Streams rows from ChatStreamListItem.uia; the buddy list; the chat resized to 360×300 by its SnapTo corners; the layout sliders tracking the lists |
| `10-…scale1.5-dpr3-crop.png`, `11-…scale2-dpr3-crop.png` | Bitmap text at HUD scale 1.5 and 2 (DPR 3): crisp, no system-font fallback |

**Live** (disposable server `mxotest_web2_*`, 2026-11-25; `play.html`, 1280×720):
- **`?e2e` with the new HUD: `pass: true`, `problems: []`.** It ran twice, the second time on the final code.
- **Latency:** the `81 4d` echo round trip is 17–73 ms. `Lag` fills to it, and the tooltip reads "Latency 73 ms".
- **Buddy list:**
  - Adding WebScout got `80 d7 … 84` (added; listed offline).
  - Adding NoSuchHandleX got `80 d7 … 41 … 0e`, shown as "NoSuchHandleX: no such player."
  - Adding WebWatcher (online) got `80 d7 84` then `80 de`, and the row shows online.
  - Removing got `80 db 08 00 84 00 00 8e`.
  - After a relog, the server's login list showed WebWatcher online and WebScout gone.
- **Chevrons:** NPCs carry `NPCRank 01`, so the target "Agent Wilson" shows one chevron.
- **Experience:** 1,282,500 at level 10 is exactly the level's threshold, so 0 pips. The preview's 3,260,000 at level 12 shows 5 pips and the bar at 55.6%.
- **Hotbar:** loading ability 2 (`80 b2`) put its icon in `Button_Item1`; the panes read 1 / 2.
- **Missions:** Tyndall with 2 offers, in MissionSelection.
- **Options:** opened by Tabs.uia's options button; the floating gear is hidden while the uia HUD is up.
- **HUD scale:** the embedded slider set to 1.5 moves `--mxo-ui-scale`, and the windows re-anchor. After the test, the scale and the HUD prefs were reset.
- **Screenshots:** `12-live-…`, `13-live-e2e-pass-uia-hud.jpg`, `14-live-options-from-tabs-button-missions-tyndall.jpg`, `15-live-hudscale-1.5-from-panel-slider-chat-resized.jpg`.

**Art cache** (same page and install, built-in browser):

| Load | Art decode |
|---|---|
| Cold, `?nocache` | 1,104–1,599 ms (32 textures) |
| Warm (OPFS hit, 32/32) | **85–162 ms** |

**Tests:**
- `tests/ffa.test.ts` (3): the header, map and pages to the last byte, map folding, measuring, and the errors.
- `tests/hud-polish.test.ts` (12): rich text, layout and wrap; SnapTo anchoring and its inverse; the snap-by-thirds drop; child layout on resize; prefs save/reset/sanitize; buddy records; the 81 4d echo; the exp thresholds.
- `tests/uia.test.ts`: plus SnapTo decoding.

## Gaps and next steps

1. **Exp pips on a live level-up:** not watched live. The threshold math is unit-tested and the preview shows it; the live character sat exactly on a threshold.
2. **Target vulnerabilities** (`Target_*_Vulnerability`): the server sends no vulnerability data (`PunishingBlows.cs` notes the retail counter is unrecovered), so they stay hidden.
3. **Readability** controls floating damage dealt and taken, ranged misses, interlock exchanges with no hit, health gained, and XP. HP numbers use positive server health changes after the first value for that view (including passive recovery). XP comes from the server grant. Display filters leave the combat log intact. Nameplate settings use the server's NPC disposition, known team or faction membership, and observed current interlock. The target frame shows the selected character's opponent when a live two-fighter interlock identifies both. Select chat streams to create a named local tab, use the picker above the UIA chat or inside CSS chat, and copy the current selection. Chat scaling uses browser-rendered text when enlarged or reduced in the UIA skin.
4. **Hotbar contents** are the loaded abilities by slot, paged. The retail client keeps its own shortcut layout (`cui.cfg`, margin type 0x0c only for a QA account), and the server doesn't store it. Use **Hotbars** to add up to eight browser-local bars. Choose a loaded ability or owned bag item, then drag it onto a slot or click the slot to assign it. Drag between slots to swap. Each bar has its own grid, orientation, visibility, and HUD edit controls. Lock the bars to keep the layout and assignments fixed while playing. Item shortcuts follow the original bag slot and item ID, so moving the item requires assigning the shortcut again. These shortcuts persist in the browser and use the same casts and item actions as the main HUD. The stock loadout and its ownership checks stay on the server.
4. **FX widgets:** 303 of 308 name particle effects by an id outside the rezmap (the FX library), and aren't drawn. The few with textured flip-book blocks (CUIFX-Code/-Codeswap) now draw. The chat FX (`ChatToolbar_FXChat`) is a CSS pulse.
5. **Paper doll and character render areas** show the client's `whiteback` backdrop; the 3D character isn't rendered into them.
6. **Missing texture `52000010`** (117 references, 32×32 placeholders) isn't in this install's rezmap.
7. **Tint data URLs:** tinted art (`UiArt.tinted`) is still encoded on the main thread at mount; it could join the OPFS cache.
8. **Italic** (`{i}`, 4 strings) is drawn upright.

## Server proposal

None. Everything above runs against the unmodified server.
