/**
 * Graphics settings panel: a small self-contained DOM panel (F10 or the gear button) over the game. Edits the
 * SettingsStore live; every change is saved to localStorage. Also shows a frame-time overlay when enabled.
 *
 * HUD scale: the panel sets the CSS variable --mxo-ui-scale on <html> (automatic = by viewport height, so a 4K
 * screen at 100% zoom gets a 2x HUD); pages apply it with `zoom: var(--mxo-ui-scale, 1)` on their HUD roots. The
 * DOM HUD is rasterised by the browser at device resolution, independently of the 3D render scale.
 */
import {
  PRESET_NAMES, type PresetName, type RenderSettings, type SettingsStore,
} from './settings';
import type { PostChain } from './post/chain';

/** Automatic HUD scale: 1 up to ~1440 CSS px of height, then grows in quarter steps (2x at 2160). */
export function autoUiScale(cssHeight: number): number {
  return Math.max(1, Math.min(2.5, Math.floor((cssHeight / 1080) * 4) / 4));
}

export function uiScaleFor(s: RenderSettings, cssHeight: number): number {
  return s.uiScale > 0 ? s.uiScale : autoUiScale(cssHeight);
}

let resizeHooked = false;
let lastSettings: RenderSettings | undefined;
export function applyUiScale(s: RenderSettings): void {
  if (typeof document === 'undefined') return;
  lastSettings = s;
  document.documentElement.style.setProperty('--mxo-ui-scale', String(uiScaleFor(s, innerHeight)));
  if (!resizeHooked) {
    resizeHooked = true;
    addEventListener('resize', () => { if (lastSettings) applyUiScale(lastSettings); });
  }
}

const CSS = `
.mxo-gfx-btn { position: fixed; right: 8px; bottom: 8px; z-index: 50; width: 28px; height: 28px; border-radius: 4px; border: 1px solid #3a7a48;
  background: rgba(4,14,8,.85); color: #8fe39b; font: 16px/26px ui-sans-serif, system-ui, sans-serif; text-align: center; cursor: pointer; zoom: var(--mxo-ui-scale, 1); padding: 0; }
.mxo-gfx { position: fixed; right: 8px; bottom: 44px; z-index: 50; width: 330px; max-height: calc(100vh / var(--mxo-ui-scale, 1) - 60px); overflow: auto;
  background: rgba(4,14,8,.92); border: 1px solid #2f6b3c; border-radius: 4px; color: #cfe8d0; font: 12px/1.4 Tahoma, Verdana, ui-sans-serif, sans-serif;
  zoom: var(--mxo-ui-scale, 1); box-shadow: 0 0 10px rgba(0,255,80,.08); }
.mxo-gfx[hidden] { display: none; }
.mxo-gfx.embedded { position: static; width: auto; max-height: none; zoom: 1; box-shadow: none; border: 0; background: transparent; }
.mxo-gfx h3 { margin: 0; padding: 4px 8px; font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: #8fe39b; background: linear-gradient(#123a1c, #0a2411); border-bottom: 1px solid #2f6b3c; display: flex; justify-content: space-between; }
.mxo-gfx h4 { margin: 8px 0 2px; font-size: 11px; color: #8fe39b; font-weight: normal; border-bottom: 1px solid #1e4a28; }
.mxo-gfx .b { padding: 4px 8px 8px; }
.mxo-gfx .presets { display: flex; flex-wrap: wrap; gap: 3px; }
.mxo-gfx button { font: inherit; color: #d8f5da; background: #0c2414; border: 1px solid #3a7a48; border-radius: 3px; padding: 1px 6px; cursor: pointer; }
.mxo-gfx button.on { background: #1f5a30; border-color: #8fe39b; }
.mxo-gfx label.row { display: grid; grid-template-columns: 120px 1fr 44px; align-items: center; gap: 4px; margin: 2px 0; }
.mxo-gfx label.row.c { grid-template-columns: 120px 1fr; }
.mxo-gfx input[type=range] { width: 100%; accent-color: #4caf50; }
.mxo-gfx select { font: inherit; color: #d8f5da; background: #0c2414; border: 1px solid #3a7a48; border-radius: 3px; }
.mxo-gfx .v { text-align: right; color: #9fc; font-variant-numeric: tabular-nums; }
.mxo-gfx .note { color: #ffb060; font-size: 11px; }
.mxo-gfx .muted { color: #7a9a80; font-size: 11px; }
.mxo-gfx-stats { position: fixed; right: 44px; bottom: 8px; z-index: 49; pointer-events: none; white-space: pre; zoom: var(--mxo-ui-scale, 1);
  font: 11px/1.3 ui-monospace, Consolas, monospace; color: #bfe; background: rgba(0,0,0,.6); padding: 4px 6px; border-radius: 3px; }
`;

type Field =
  | { k: keyof RenderSettings; label: string; type: 'check' }
  | { k: keyof RenderSettings; label: string; type: 'range'; min: number; max: number; step: number; fmt?: (v: number) => string }
  | { k: keyof RenderSettings; label: string; type: 'select'; options: [string | number, string][] };

const SECTIONS: [string, Field[]][] = [
  ['Resolution', [
    { k: 'maxPixels', label: 'Resolution cap', type: 'select', options: [[0, 'Native'], [3840 * 2160, '4K (3840×2160)'], [2560 * 1440, '1440p (2560×1440)'], [1920 * 1080, '1080p (1920×1080)'], [1600 * 900, '900p (1600×900)'], [1280 * 720, '720p (1280×720)']] },
    { k: 'renderScale', label: 'Render scale', type: 'range', min: 0.5, max: 2, step: 0.05, fmt: (v) => Math.round(v * 100) + '%' },
    { k: 'dynamicResolution', label: 'Dynamic resolution', type: 'check' },
    { k: 'targetFps', label: 'Target frame rate', type: 'select', options: [[30, '30'], [60, '60'], [75, '75'], [90, '90'], [120, '120'], [144, '144'], [165, '165'], [240, '240']] },
    { k: 'minRenderScale', label: 'Lowest scale', type: 'range', min: 0.5, max: 1, step: 0.05, fmt: (v) => Math.round(v * 100) + '%' },
    { k: 'sharpness', label: 'Sharpening', type: 'range', min: 0, max: 1, step: 0.05, fmt: (v) => v.toFixed(2) },
    { k: 'fovDeg', label: 'Field of view', type: 'range', min: 45, max: 100, step: 1, fmt: (v) => v + '°' },
    { k: 'uiScale', label: 'HUD scale (0 = auto)', type: 'range', min: 0, max: 3, step: 0.05, fmt: (v) => (v === 0 ? 'auto' : v.toFixed(2)) },
  ]],
  ['Anti-aliasing & textures', [
    { k: 'aa', label: 'Anti-aliasing', type: 'select', options: [['taa', 'TAA (temporal, upscaling)'], ['msaa', 'MSAA 4x'], ['fxaa', 'FXAA'], ['off', 'Off']] },
    { k: 'anisotropy', label: 'Anisotropic filtering', type: 'select', options: [[1, 'Off'], [2, '2x'], [4, '4x'], [8, '8x'], [16, '16x']] },
  ]],
  ['Lighting', [
    { k: 'hdr', label: 'HDR lighting', type: 'check' },
    { k: 'tonemap', label: 'Tonemapper', type: 'select', options: [['neutral', 'Neutral (as authored)'], ['aces', 'ACES (filmic)'], ['agx', 'AgX (filmic)']] },
    { k: 'exposure', label: 'Exposure (EV)', type: 'range', min: -3, max: 3, step: 0.1, fmt: (v) => (v > 0 ? '+' : '') + v.toFixed(1) },
    { k: 'shadows', label: 'Sun shadows', type: 'select', options: [['off', 'Off'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High']] },
    { k: 'ssao', label: 'Ambient occlusion', type: 'check' },
    { k: 'ssaoFull', label: 'AO full resolution', type: 'check' },
    { k: 'bloom', label: 'Bloom', type: 'check' },
    { k: 'bloomIntensity', label: 'Bloom intensity', type: 'range', min: 0, max: 1, step: 0.05, fmt: (v) => v.toFixed(2) },
    { k: 'enhancedCharacters', label: 'Enhanced characters', type: 'check' },
  ]],
  ['World', [
    { k: 'drawDistance', label: 'Draw distance', type: 'range', min: 0.5, max: 4, step: 0.25, fmt: (v) => v.toFixed(2) + 'x' },
    { k: 'atmosphere', label: 'Atmosphere (haze: height fog, sky scattering, no hard fog end)', type: 'check' },
    { k: 'hazeTint', label: 'Haze green tint', type: 'range', min: 0, max: 1, step: 0.05, fmt: (v) => v.toFixed(2) },
    // [world8] the original's surface detail (on in every preset, Classic included)
    { k: 'shadowDecals', label: 'Prop shadow decals', type: 'check' },
    { k: 'bumpMaps', label: 'Bump-mapped reflections', type: 'check' },
    { k: 'props', label: 'Object props', type: 'check' },
    // [lod] draw-distance package (docs/PERF.md); the Remastered preset turns these on
    { k: 'gpuCulling', label: 'GPU occlusion culling', type: 'check' },
    { k: 'cityHorizon', label: 'District to the horizon (HLOD)', type: 'check' },
    { k: 'otherDistricts', label: 'Other districts on the horizon (approximate placement)', type: 'check' },
    { k: 'farTextures', label: 'Textured far LOD', type: 'check' },
    { k: 'farFacades', label: 'Far LOD façades (side bake)', type: 'check' },
    { k: 'farGlow', label: 'Far window glow', type: 'check' },
    { k: 'skylineBake', label: 'Skyline bake (other districts)', type: 'check' },
    { k: 'skylineMeshes', label: 'Skyline landmarks as real meshes', type: 'check' },
    { k: 'buildingDetail', label: 'Building detail distance', type: 'select', options: [[1, 'Off (1.0x)'], [1.4, 'Medium (1.4x)'], [1.75, 'High (1.75x)'], [2, 'Far (2.0x)']] },
    { k: 'lodFade', label: 'Dithered LOD cross-fades', type: 'check' },
    { k: 'impostors', label: 'Distant character impostors', type: 'check' },
    // docs/PERF.md frame round 5: off in every preset until it has been checked more widely
    { k: 'worldBundles', label: 'Merged world shadows when still (experimental)', type: 'check' },
  ]],
  ['', [{ k: 'showStats', label: 'Frame-time overlay', type: 'check' }]],
];

const PRESET_LABEL: Record<PresetName, string> = { classic: 'Classic', low: 'Low', medium: 'Medium', high: 'High', remastered: 'Remastered' };

export interface PanelOptions {
  chain?: () => PostChain | undefined;
  /** Where the panel goes (default document.body). */
  parent?: HTMLElement;
  /** Toggle key (KeyboardEvent.code, default F10); '' for none. */
  hotkey?: string;
  /**
   * Embedded: no floating window, gear button or hotkey; the panel body (presets + every graphics field, HUD scale
   * included) is appended to `parent` as a plain block, so a game settings window (src/ui) can host it as its
   * "Graphics" section. Same SettingsStore, so both stay in sync.
   */
  embedded?: boolean;
}

export class SettingsPanel {
  readonly el: HTMLDivElement;
  readonly button: HTMLButtonElement;
  readonly stats: HTMLDivElement;
  private inputs = new Map<keyof RenderSettings, { input: HTMLInputElement | HTMLSelectElement; out?: HTMLElement; f: Field }>();
  private presetButtons = new Map<string, HTMLButtonElement>();
  private note: HTMLDivElement;
  private timer?: number;

  constructor(private store: SettingsStore, private o: PanelOptions = {}) {
    if (!document.getElementById('mxo-gfx-css')) {
      const st = document.createElement('style'); st.id = 'mxo-gfx-css'; st.textContent = CSS; document.head.append(st);
    }
    const parent = o.parent ?? document.body;
    this.button = document.createElement('button');
    this.button.className = 'mxo-gfx-btn'; this.button.title = 'Graphics settings (F10)'; this.button.textContent = '⚙';
    this.el = document.createElement('div');
    this.el.className = 'mxo-gfx'; this.el.hidden = true;
    this.stats = document.createElement('div');
    this.stats.className = 'mxo-gfx-stats'; this.stats.hidden = true;
    this.el.innerHTML = `<h3><span>Graphics</span><span class="muted" data-preset></span></h3><div class="b"></div>`;
    const body = this.el.querySelector('.b') as HTMLDivElement;
    const presets = document.createElement('div');
    presets.className = 'presets';
    for (const p of PRESET_NAMES) {
      const b = document.createElement('button');
      b.textContent = PRESET_LABEL[p];
      b.title = p === 'classic' ? 'As close to the original as practical' : p === 'remastered' ? 'Every modern feature on' : `${PRESET_LABEL[p]} quality`;
      b.onclick = () => this.store.usePreset(p);
      presets.append(b);
      this.presetButtons.set(p, b);
    }
    body.append(presets);
    this.note = document.createElement('div');
    this.note.className = 'note';
    body.append(this.note);
    for (const [title, fields] of SECTIONS) {
      if (title) { const h = document.createElement('h4'); h.textContent = title; body.append(h); }
      for (const f of fields) body.append(this.field(f));
    }
    if (o.embedded) {
      this.el.className = 'mxo-gfx embedded'; this.el.hidden = false;
      this.el.querySelector('h3')?.remove();
      parent.append(this.el, this.stats);
    } else parent.append(this.button, this.el, this.stats);
    this.button.onclick = () => this.toggle();
    // The panel is a UI surface: keep game keys and clicks from leaking through.
    for (const ev of ['keydown', 'keyup', 'pointerdown', 'click', 'wheel'] as const) this.el.addEventListener(ev, (e) => e.stopPropagation());
    if (!o.embedded && o.hotkey !== '') addEventListener('keydown', (e) => { if (e.code === (o.hotkey ?? 'F10')) { e.preventDefault(); this.toggle(); } });
    store.subscribe(() => this.sync());
    this.sync();
    this.timer = window.setInterval(() => this.updateStats(), 250);
  }

  toggle(show = this.el.hidden): void {
    this.el.hidden = !show;
    if (show && document.pointerLockElement) document.exitPointerLock();
  }

  private field(f: Field): HTMLElement {
    const row = document.createElement('label');
    row.className = 'row' + (f.type !== 'range' ? ' c' : '');
    const name = document.createElement('span'); name.textContent = f.label;
    row.append(name);
    let input: HTMLInputElement | HTMLSelectElement;
    let out: HTMLElement | undefined;
    if (f.type === 'check') {
      const i = document.createElement('input'); i.type = 'checkbox';
      i.onchange = () => this.store.set({ [f.k]: i.checked } as Partial<RenderSettings>);
      input = i;
    } else if (f.type === 'range') {
      const i = document.createElement('input'); i.type = 'range';
      i.min = String(f.min); i.max = String(f.max); i.step = String(f.step);
      i.oninput = () => this.store.set({ [f.k]: Number(i.value) } as Partial<RenderSettings>);
      input = i;
      out = document.createElement('span'); out.className = 'v';
    } else {
      const sel = document.createElement('select');
      for (const [v, l] of f.options) sel.add(new Option(l, String(v)));
      sel.onchange = () => {
        const raw = sel.value; const num = Number(raw);
        this.store.set({ [f.k]: typeof f.options[0][0] === 'number' ? num : raw } as Partial<RenderSettings>);
      };
      input = sel;
    }
    row.append(input);
    if (out) row.append(out);
    this.inputs.set(f.k, { input, out, f });
    return row;
  }

  sync(): void {
    const s = this.store.settings;
    for (const [k, { input, out, f }] of this.inputs) {
      const v = s[k];
      if (f.type === 'check') (input as HTMLInputElement).checked = !!v;
      else input.value = String(v);
      if (out && f.type === 'range') out.textContent = f.fmt ? f.fmt(v as number) : String(v);
    }
    const p = this.store.preset;
    for (const [name, b] of this.presetButtons) b.classList.toggle('on', name === p);
    const label = this.el.querySelector('[data-preset]') as HTMLElement | null;
    if (label) label.textContent = p === 'custom' ? 'custom' : PRESET_LABEL[p];
    const chain = this.o.chain?.();
    const wantMs = s.aa === 'msaa' ? 4 : 1;
    this.note.textContent = chain && chain.sampleCount !== wantMs ? `MSAA ${wantMs > 1 ? 'on' : 'off'} takes effect after reloading the page.` : '';
    this.stats.hidden = !s.showStats;
  }

  private updateStats(): void {
    if (this.stats.hidden) return;
    const c = this.o.chain?.();
    if (!c) return;
    const st = c.stats;
    const passes = st.passes ? Object.entries(st.passes).map(([k, v]) => `${k.padEnd(12)} ${v.toFixed(2)}`).join('\n') : 'no GPU timestamps';
    this.stats.textContent =
      `${st.renderWidth}x${st.renderHeight} -> ${st.outputWidth}x${st.outputHeight} (${Math.round(st.scale * 100)}%)\n` +
      `AA ${st.aa}${st.sampleCount > 1 ? ' x' + st.sampleCount : ''}   GPU ${st.gpuMs != null ? st.gpuMs.toFixed(2) + ' ms' : 'n/a'}\n` + passes;
  }

  dispose(): void { clearInterval(this.timer); this.el.remove(); this.button.remove(); this.stats.remove(); }
}
