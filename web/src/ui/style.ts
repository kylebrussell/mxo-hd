/** HUD styles, injected once by mountHud (kept in TS so the HUD is one import). Colours: the client's colormap.xml chat colours. */
export const HUD_CSS = `
.mxo-hud { position: fixed; inset: 0; pointer-events: none; font: 12px/1.35 Tahoma, Verdana, ui-sans-serif, sans-serif; color: #cfe8d0; z-index: 10; }
.mxo-hud * { box-sizing: border-box; }
.mxo-hud .pane { pointer-events: auto; position: absolute; background: rgba(4, 14, 8, .82); border: 1px solid #2f6b3c; border-radius: 4px; box-shadow: 0 0 8px rgba(0, 255, 80, .08); }
.mxo-hud .pane h2 { margin: 0; padding: 3px 8px; font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: #8fe39b; background: linear-gradient(#123a1c, #0a2411); border-bottom: 1px solid #2f6b3c; cursor: move; user-select: none; display: flex; justify-content: space-between; }
.mxo-hud .pane h2 .x { cursor: pointer; color: #6a9; padding-left: 8px; }
.mxo-hud .body { padding: 6px 8px; }
.mxo-hud button, .mxo-hud input, .mxo-hud select { font: inherit; color: #d8f5da; background: #0c2414; border: 1px solid #3a7a48; border-radius: 3px; padding: 1px 6px; }
.mxo-hud button:hover { background: #164226; }
.mxo-hud button:disabled { opacity: .45; }
.mxo-hud .muted { color: #7a9a80; }
.mxo-hud .warn { color: #ffb060; }
.mxo-hud .bar { position: relative; height: 12px; background: #0a1a0e; border: 1px solid #2a5a34; border-radius: 2px; margin: 2px 0; overflow: hidden; }
.mxo-hud .bar > i { position: absolute; inset: 0 auto 0 0; display: block; }
.mxo-hud .bar > span { position: relative; display: block; text-align: center; font-size: 10px; line-height: 11px; color: #fff; text-shadow: 0 0 2px #000; }
.mxo-hud .hp > i { background: linear-gradient(#e04848, #8a1e1e); }
.mxo-hud .is > i { background: linear-gradient(#4a9cff, #1d4f9a); }
.mxo-hud .xp > i { background: linear-gradient(#e0d048, #8a7a1e); }
.mxo-hud .cast > i { background: linear-gradient(#ffe070, #a08020); }
/* vitals and target */
.mxo-hud .vitals { top: 8px; left: 50%; transform: translateX(-102%); width: 250px; }
.mxo-hud .target { top: 8px; left: 50%; transform: translateX(2%); width: 250px; }
.mxo-hud .vitals .name, .mxo-hud .target .name { font-weight: bold; color: #e8ffe8; display: flex; justify-content: space-between; }
.mxo-hud .nearby { max-height: 120px; overflow: auto; margin-top: 4px; border-top: 1px solid #1e4a28; }
.mxo-hud .nearby div { cursor: pointer; padding: 1px 2px; display: flex; justify-content: space-between; }
.mxo-hud .nearby div:hover { background: #164226; }
.mxo-hud .nearby .sel { background: #1f5a30; }
.mxo-hud .kind-npc { color: #ff9a7a; } .mxo-hud .kind-player { color: #8fd0ff; } .mxo-hud .kind-object { color: #b8b8a0; }
/* chat */
.mxo-hud .chat { left: 8px; bottom: 8px; width: 440px; height: 250px; display: flex; flex-direction: column; }
.mxo-hud .chat .tabs { display: flex; gap: 2px; padding: 2px 4px; border-bottom: 1px solid #1e4a28; }
.mxo-hud .chat .tabs button { padding: 0 6px; font-size: 11px; }
.mxo-hud .chat .tabs .on { background: #1f5a30; }
.mxo-hud .chat .lines { flex: 1; overflow-y: auto; padding: 3px 6px; word-wrap: break-word; }
.mxo-hud .chat .lines div { margin: 1px 0; }
.mxo-hud .chat form { display: flex; gap: 4px; padding: 4px; border-top: 1px solid #1e4a28; }
.mxo-hud .chat form input { flex: 1; }
.mxo-hud .ch-area { color: #40ff40; } .mxo-hud .ch-tell { color: #40c040; } .mxo-hud .ch-crew { color: #c0c040; }
.mxo-hud .ch-faction { color: #40ffff; } .mxo-hud .ch-team { color: #80c0ff; } .mxo-hud .ch-system { color: #ffffff; }
.mxo-hud .ch-broadcast { color: #ffffff; } .mxo-hud .ch-modal { color: #ff8040; } .mxo-hud .ch-self { color: #20b020; }
.mxo-hud .ch-ability { color: #ffff00; }
/* ability bar */
.mxo-hud .abar { bottom: 8px; left: 50%; transform: translateX(-50%); display: flex; gap: 3px; padding: 4px; }
.mxo-hud .slot { position: relative; width: 38px; height: 38px; border: 1px solid #3a7a48; border-radius: 3px; background: #071a0c center / 32px 32px no-repeat; cursor: pointer; }
.mxo-hud .slot:hover { border-color: #8fe39b; }
.mxo-hud .slot .lv { position: absolute; right: 1px; bottom: 0; font-size: 9px; color: #fff; text-shadow: 0 0 2px #000; }
.mxo-hud .slot .key { position: absolute; left: 2px; top: 0; font-size: 9px; color: #9fc; text-shadow: 0 0 2px #000; }
.mxo-hud .slot .cd { position: absolute; inset: 0; background: rgba(0, 0, 0, .6); color: #ffd; display: flex; align-items: center; justify-content: center; font-size: 11px; }
.mxo-hud .slot .txt { position: absolute; inset: 2px; font-size: 8px; line-height: 9px; overflow: hidden; color: #cfe; }
.mxo-hud .castbar { position: absolute; bottom: 58px; left: 50%; transform: translateX(-50%); width: 240px; pointer-events: none; }
/* toolbar and windows */
.mxo-hud .toolbar { right: 8px; top: 50%; transform: translateY(-50%); display: flex; flex-direction: column; gap: 3px; padding: 4px; }
.mxo-hud .win { width: 330px; max-height: 70vh; display: flex; flex-direction: column; }
.mxo-hud .win .body { overflow: auto; }
.mxo-hud table { border-collapse: collapse; width: 100%; }
.mxo-hud td, .mxo-hud th { padding: 1px 4px; text-align: left; vertical-align: middle; }
.mxo-hud th { color: #8fe39b; font-weight: normal; border-bottom: 1px solid #1e4a28; }
.mxo-hud tr.pick { cursor: pointer; } .mxo-hud tr.pick:hover { background: #164226; }
.mxo-hud img.icon { width: 24px; height: 24px; vertical-align: middle; image-rendering: pixelated; }
.mxo-hud .grid { display: grid; grid-template-columns: repeat(6, 44px); gap: 4px; }
.mxo-hud .grid .slot { width: 44px; height: 44px; }
.mxo-hud .grid .slot.sel { border-color: #ffe070; }
.mxo-hud .map canvas { display: block; width: 100%; image-rendering: auto; background: #000; }
.mxo-hud .kv { display: grid; grid-template-columns: auto 1fr; gap: 1px 10px; }
.mxo-hud .kv b { color: #8fe39b; font-weight: normal; }
.mxo-hud .section { margin: 6px 0 2px; color: #8fe39b; border-bottom: 1px solid #1e4a28; }
`;
