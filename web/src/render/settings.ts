/**
 * Render settings and quality presets, saved per browser (localStorage). Pure data + validation; the settings panel
 * (settings-panel.ts) edits them and the renderer / post chain read them every frame.
 *
 * Presets:
 *   classic     as close to the original client as practical: its lighting curve, fog and draw distance, no
 *               post effects; only native-resolution crispness, MSAA and better texture filtering are added.
 *   low/medium/high   scalable modern settings (medium is the laptop iGPU target with dynamic resolution). Their
 *               output is capped at 720p / 1080p / 4K pixel counts (maxPixels) so high-DPI screens don't multiply
 *               the cost; classic and remastered render at native resolution.
 *   remastered  everything on: TAA upscaling + sharpening, HDR lighting with a filmic tonemapper, bloom, SSAO,
 *               cascaded sun shadows, longer draw distance, atmosphere, enhanced character shading.
 */

export type AAMode = 'off' | 'fxaa' | 'msaa' | 'taa';
export type Tonemap = 'aces' | 'agx' | 'neutral';
export type ShadowQuality = 'off' | 'low' | 'medium' | 'high';
export type PresetName = 'classic' | 'low' | 'medium' | 'high' | 'remastered';

export interface RenderSettings {
  /** Render resolution as a fraction of the output (device-pixel) resolution, 0.5–2. */
  renderScale: number;
  /**
   * Resolution cap (docs/PERF.md "High resolution"): the output (the canvas and the post chain's TAA, bloom and
   * tonemap targets) holds at most this many pixels, and the browser scales the image up to the screen; the HUD stays at
   * device resolution. 0 = native. One of RESOLUTION_CAPS.
   */
  maxPixels: number;
  /** Lower the render scale (down to minRenderScale) to hold targetFps. */
  dynamicResolution: boolean;
  targetFps: number;
  minRenderScale: number;
  /** Contrast-adaptive sharpening after upscaling / TAA, 0–1. */
  sharpness: number;
  aa: AAMode;
  /** Sampler anisotropy. */
  anisotropy: 1 | 2 | 4 | 8 | 16;
  /** HDR lighting (sun/ambient headroom, emissive boost) with a filmic tonemapper. Off = the original's curve. */
  hdr: boolean;
  tonemap: Tonemap;
  /** Exposure in EV stops (HDR only). */
  exposure: number;
  bloom: boolean;
  bloomIntensity: number;
  ssao: boolean;
  /** Full-resolution SSAO (else half). */
  ssaoFull: boolean;
  shadows: ShadowQuality;
  /** Draw distance as a multiple of the original's. */
  drawDistance: number;
  /** Height fog and sun scattering on top of the original distance fog. */
  atmosphere: boolean;
  /** Character lighting: the original's, or wrapped diffuse + specular + rim + shadows. */
  enhancedCharacters: boolean;
  /**
   * [world8] The original's surface detail, drawn in every preset (the original drew it): prop shadow decals baked
   * under .sid props, the bump-perturbed reflections of the interior bump-env style, and game-object props (benches,
   * computers, desks) from their gob models. Each can be switched off.
   */
  shadowDecals: boolean;
  bumpMaps: boolean;
  props: boolean;
  /**
   * [lod] GPU culling of the world's batches: frustum, and occlusion against last frame's depth pyramid (Hi-Z), in a
   * compute pass that writes the draws' indirect arguments (src/render/cull). What makes long draw distances affordable.
   */
  gpuCulling: boolean;
  /**
   * [lod] The whole district to the horizon: the silhouettes past the streaming radius merged into a few HLOD clusters
   * (src/world/hlod.ts), cached locally, and the fog end moved out to the horizon.
   */
  cityHorizon: boolean;
  /**
   * [lod] The other two districts on the horizon as silhouettes, at APPROXIMATE hand-placed offsets
   * (src/world/district-offsets.json): the retail client never drew one district from another.
   */
  otherDistricts: boolean;
  /**
   * [lod] Textured far LOD: the silhouettes and HLOD clusters take a top-down atlas baked from each sector's real
   * textures (src/world/far-atlas.ts, cached locally) in place of the flat grey.
   */
  farTextures: boolean;
  /** [lod] The far atlas also baked from the four sides: silhouette walls carry their sector's façades. */
  farFacades: boolean;
  /** [lod] The far silhouettes' lit windows (the atlas's glow mask) glow unlit, out to the horizon. */
  farGlow: boolean;
  /** [lod] The other districts' skyline silhouettes baked too (façades and glow; their own smaller far atlases). */
  skylineBake: boolean;
  /** [lod] The other districts' tallest buildings as their real far-tier meshes (original uvs and textures). */
  skylineMeshes: boolean;
  /**
   * [lod] The mid band: the far exterior tier (real meshes, original uvs and textures, no small props) reaches
   * this many times as far before the silhouettes take over ("Building detail distance": one of BUILDING_DETAIL;
   * 1 = off).
   */
  buildingDetail: number;
  /** [lod] A subtle green in the atmospheric haze (0 none, 1 strongest); used while `atmosphere` is on. */
  hazeTint: number;
  /** [lod] Distant characters (past 35 m, IMPOSTOR_NEAR) as cheap instanced impostors (src/render/impostors.ts). */
  impostors: boolean;
  /** [lod] Dithered (screen-door) cross-fades when the world swaps a sector's LOD: no popping. */
  lodFade: boolean;
  /**
   * docs/PERF.md frame round 5 (experimental, off in every preset): the world's static sectors drawn into the shadow
   * cascades from one recording per cascade, made again only when the shown set changes or the eye moves on.
   */
  worldBundles: boolean;
  /**
   * docs/RENDER-WORKER.md: draw in a dedicated worker (an OffscreenCanvas) instead of on the page. 'auto' uses it where
   * the browser can (feature detection), 'off' never. Personal, not part of presets; read once at start-up (a change
   * applies on reload). Off by default until the last step of the move.
   */
  renderWorker: 'auto' | 'on' | 'off';
  /** Vertical field of view in degrees at 4:3; wider screens see more to the sides (Hor+). */
  fovDeg: number;
  /** HUD scale; 0 = automatic (by viewport height). */
  uiScale: number;
  /** Frame-time overlay. */
  showStats: boolean;
}

export interface SavedSettings { preset: PresetName | 'custom'; settings: RenderSettings }

/** The resolution cap's steps (settings.maxPixels): native, then the pixel counts of 4K, 1440p, 1080p, 900p, 720p. */
export const RESOLUTION_CAPS = [0, 3840 * 2160, 2560 * 1440, 1920 * 1080, 1600 * 900, 1280 * 720] as const;

const BASE: RenderSettings = {
  renderScale: 1, maxPixels: 0, dynamicResolution: false, targetFps: 60, minRenderScale: 0.5, sharpness: 0,
  aa: 'msaa', anisotropy: 16, hdr: false, tonemap: 'neutral', exposure: 0, bloom: false, bloomIntensity: 0.5,
  ssao: false, ssaoFull: false, shadows: 'off', drawDistance: 1, atmosphere: false, enhancedCharacters: false,
  shadowDecals: true, bumpMaps: true, props: true, gpuCulling: false, cityHorizon: false, otherDistricts: false, farTextures: false, farFacades: false, farGlow: false, skylineBake: false, skylineMeshes: false, buildingDetail: 1, hazeTint: 0, impostors: false, lodFade: false, worldBundles: false, renderWorker: 'off',
  fovDeg: 63, uiScale: 0, showStats: false,
};

/** Fields a preset sets; fovDeg, uiScale, targetFps and showStats are personal and survive preset changes. */
export const PRESET_FIELDS = [
  'renderScale', 'maxPixels', 'dynamicResolution', 'minRenderScale', 'sharpness', 'aa', 'anisotropy', 'hdr', 'tonemap', 'exposure',
  'bloom', 'bloomIntensity', 'ssao', 'ssaoFull', 'shadows', 'drawDistance', 'atmosphere', 'enhancedCharacters',
  'shadowDecals', 'bumpMaps', 'props', 'gpuCulling', 'cityHorizon', 'otherDistricts', 'farTextures', 'farFacades', 'farGlow', 'skylineBake', 'skylineMeshes', 'buildingDetail', 'hazeTint', 'impostors', 'lodFade',
] as const satisfies readonly (keyof RenderSettings)[];

type PresetValues = Pick<RenderSettings, (typeof PRESET_FIELDS)[number]>;
const pick = (s: RenderSettings): PresetValues => Object.fromEntries(PRESET_FIELDS.map((k) => [k, s[k]])) as PresetValues;

export const PRESETS: Record<PresetName, PresetValues> = {
  classic: pick({ ...BASE }),
  low: pick({ ...BASE, renderScale: 0.75, maxPixels: 1280 * 720, dynamicResolution: true, minRenderScale: 0.5, sharpness: 0.4, aa: 'fxaa', anisotropy: 4, drawDistance: 0.75 }),
  medium: pick({
    ...BASE, renderScale: 1, maxPixels: 1920 * 1080, dynamicResolution: true, minRenderScale: 0.5, sharpness: 0.4, aa: 'taa', anisotropy: 8,
    hdr: true, tonemap: 'neutral', bloom: true, bloomIntensity: 0.4, shadows: 'low', drawDistance: 1.25,
  }),
  high: pick({
    ...BASE, renderScale: 1, maxPixels: 3840 * 2160, dynamicResolution: true, minRenderScale: 0.6, sharpness: 0.35, aa: 'taa', anisotropy: 16,
    hdr: true, tonemap: 'neutral', bloom: true, ssao: true, shadows: 'medium', drawDistance: 1.5, atmosphere: true, enhancedCharacters: true,
  }),
  remastered: pick({
    ...BASE, renderScale: 1, dynamicResolution: true, minRenderScale: 0.67, sharpness: 0.3, aa: 'taa', anisotropy: 16,
    hdr: true, tonemap: 'neutral', bloom: true, bloomIntensity: 0.55, ssao: true, ssaoFull: true, shadows: 'high', drawDistance: 2,
    atmosphere: true, enhancedCharacters: true, gpuCulling: true, cityHorizon: true, otherDistricts: true, farTextures: true, farFacades: true, farGlow: true, skylineBake: true, skylineMeshes: true, buildingDetail: 1.4, hazeTint: 0.35, impostors: true, lodFade: true,
  }),
};

export const PRESET_NAMES = Object.keys(PRESETS) as PresetName[];
export const DEFAULT_PRESET: PresetName = 'high';

export function defaultSettings(preset: PresetName = DEFAULT_PRESET): RenderSettings {
  return { ...BASE, ...PRESETS[preset] };
}

export function applyPreset(s: RenderSettings, preset: PresetName): RenderSettings {
  return { ...s, ...PRESETS[preset] };
}

/** Which preset these settings equal on every preset field, or 'custom'. */
export function matchPreset(s: RenderSettings): PresetName | 'custom' {
  for (const name of PRESET_NAMES) {
    const p = PRESETS[name];
    if (PRESET_FIELDS.every((k) => p[k] === s[k])) return name;
  }
  return 'custom';
}

// ---------------------------------------------------------------- validation
const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
const oneOf = <T extends string | number>(v: unknown, xs: readonly T[], d: T): T => (xs.includes(v as T) ? (v as T) : d);

/** Clamp / repair any object into valid settings (unknown fields dropped, bad ones defaulted). */
export function sanitize(x: unknown, base: RenderSettings = defaultSettings()): RenderSettings {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const s: RenderSettings = {
    renderScale: num(o.renderScale, 0.5, 2, base.renderScale),
    maxPixels: oneOf(o.maxPixels, RESOLUTION_CAPS, base.maxPixels as (typeof RESOLUTION_CAPS)[number]),
    dynamicResolution: bool(o.dynamicResolution, base.dynamicResolution),
    targetFps: num(o.targetFps, 30, 240, base.targetFps),
    minRenderScale: num(o.minRenderScale, 0.5, 1, base.minRenderScale),
    sharpness: num(o.sharpness, 0, 1, base.sharpness),
    aa: oneOf(o.aa, ['off', 'fxaa', 'msaa', 'taa'] as const, base.aa),
    anisotropy: oneOf(o.anisotropy, [1, 2, 4, 8, 16] as const, base.anisotropy),
    hdr: bool(o.hdr, base.hdr),
    tonemap: oneOf(o.tonemap, ['aces', 'agx', 'neutral'] as const, base.tonemap),
    exposure: num(o.exposure, -3, 3, base.exposure),
    bloom: bool(o.bloom, base.bloom),
    bloomIntensity: num(o.bloomIntensity, 0, 1, base.bloomIntensity),
    ssao: bool(o.ssao, base.ssao),
    ssaoFull: bool(o.ssaoFull, base.ssaoFull),
    shadows: oneOf(o.shadows, ['off', 'low', 'medium', 'high'] as const, base.shadows),
    drawDistance: num(o.drawDistance, 0.5, 4, base.drawDistance),
    atmosphere: bool(o.atmosphere, base.atmosphere),
    enhancedCharacters: bool(o.enhancedCharacters, base.enhancedCharacters),
    shadowDecals: bool(o.shadowDecals, base.shadowDecals),
    bumpMaps: bool(o.bumpMaps, base.bumpMaps),
    props: bool(o.props, base.props),
    gpuCulling: bool(o.gpuCulling, base.gpuCulling),
    cityHorizon: bool(o.cityHorizon, base.cityHorizon),
    otherDistricts: bool(o.otherDistricts, base.otherDistricts),
    farTextures: bool(o.farTextures, base.farTextures),
    farFacades: bool(o.farFacades, base.farFacades),
    farGlow: bool(o.farGlow, base.farGlow),
    skylineBake: bool(o.skylineBake, base.skylineBake),
    skylineMeshes: bool(o.skylineMeshes, base.skylineMeshes),
    // (saved before the setting had steps: midBand on was the 1.75x band)
    buildingDetail: snapDetail(o.buildingDetail ?? (o.midBand === true ? 1.75 : o.midBand === false ? 1 : undefined), base.buildingDetail),
    hazeTint: num(o.hazeTint, 0, 1, base.hazeTint),
    impostors: bool(o.impostors, base.impostors),
    lodFade: bool(o.lodFade, base.lodFade),
    worldBundles: bool(o.worldBundles, base.worldBundles),
    renderWorker: oneOf(o.renderWorker, ['auto', 'on', 'off'] as const, base.renderWorker),
    fovDeg: num(o.fovDeg, 45, 100, base.fovDeg),
    uiScale: o.uiScale === 0 ? 0 : num(o.uiScale, 0.5, 3, base.uiScale),
    showStats: bool(o.showStats, base.showStats),
  };
  return s;
}

const VERSION = 1;
export const STORAGE_KEY = 'mxo.render.settings';

export function serialize(s: RenderSettings): string {
  return JSON.stringify({ v: VERSION, preset: matchPreset(s), settings: s });
}

/** Parse saved settings; anything unreadable gives the default preset. */
export function deserialize(text: string | null | undefined): SavedSettings {
  if (!text) return { preset: DEFAULT_PRESET, settings: defaultSettings() };
  let o: any;
  try { o = JSON.parse(text); } catch { return { preset: DEFAULT_PRESET, settings: defaultSettings() }; }
  if (!o || typeof o !== 'object' || o.v !== VERSION) return { preset: DEFAULT_PRESET, settings: defaultSettings() };
  const preset = PRESET_NAMES.includes(o.preset) ? (o.preset as PresetName) : undefined;
  const settings = sanitize(o.settings, defaultSettings(preset ?? DEFAULT_PRESET));
  return { preset: matchPreset(settings), settings };
}

interface StorageLike { getItem(k: string): string | null; setItem(k: string, v: string): void }
function storage(): StorageLike | undefined {
  try { return typeof localStorage !== 'undefined' ? localStorage : undefined; } catch { return undefined; }
}

/**
 * The live settings object shared by renderer, post chain and panel. `?preset=classic` (or any preset name) in the
 * URL overrides the saved choice for this page load without saving it (handy for comparisons and benchmarks).
 */
export class SettingsStore {
  private listeners = new Set<(s: RenderSettings) => void>();
  settings: RenderSettings;
  constructor(private store: StorageLike | undefined = storage(), urlPreset?: string | null) {
    let saved: SavedSettings;
    try { saved = deserialize(this.store?.getItem(STORAGE_KEY)); } catch { saved = deserialize(null); }
    this.settings = saved.settings;
    if (urlPreset && PRESET_NAMES.includes(urlPreset as PresetName)) this.settings = applyPreset(this.settings, urlPreset as PresetName);
  }
  get preset(): PresetName | 'custom' { return matchPreset(this.settings); }
  set(patch: Partial<RenderSettings>, save = true): void {
    this.settings = sanitize({ ...this.settings, ...patch }, this.settings);
    if (save) this.save();
    for (const f of this.listeners) f(this.settings);
  }
  usePreset(p: PresetName): void { this.set(PRESETS[p]); }
  save(): void { try { this.store?.setItem(STORAGE_KEY, serialize(this.settings)); } catch { /* private mode / quota */ } }
  subscribe(f: (s: RenderSettings) => void): () => void { this.listeners.add(f); return () => this.listeners.delete(f); }
}

// ---------------------------------------------------------------- streaming quality (Stage 1's world/quality.ts)
import { QUALITY, type Quality } from '../world/quality';

/**
 * The world streaming parameters for these settings: one system, not two. Distances (detail tiers, far-LOD
 * silhouettes, interiors) are Stage 1's medium tier scaled by drawDistance (1 = the original's reach); memory and
 * upload budgets follow the preset's class (low / medium / high / ultra).
 */
/** [lod] The "Building detail distance" steps (settings.buildingDetail): how far the far exterior tier reaches. */
export const BUILDING_DETAIL = [1, 1.4, 1.75, 2] as const;

/** The nearest step to a saved or given value (the default when it isn't a number). */
export function snapDetail(v: unknown, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return BUILDING_DETAIL.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a), BUILDING_DETAIL[0] as number);
}

/**
 * docs/PERF.md frame round 29: the world quality a player on this preset streams with (first run, nothing changed), i.e.
 * the tier params its derived keys carry; tools/prebuild.ts builds with it so a host's prebuilt data matches.
 */
export function presetWorldQuality(name: PresetName): Quality { return worldQuality(defaultSettings(name)); }

export function worldQuality(s: RenderSettings): Quality {
  const preset = matchPreset(s);
  const tier = preset === 'low' ? 'low' : preset === 'high' ? 'high' : preset === 'remastered' ? 'ultra'
    : preset === 'custom' ? (s.drawDistance > 1.5 ? 'ultra' : s.drawDistance > 1 ? 'high' : 'medium') : 'medium';
  const b = QUALITY[tier], m = QUALITY.medium, dd = s.drawDistance;
  return {
    ...b, name: preset,
    near: Math.round(m.near * dd), mid: Math.round(m.mid * dd), far: Math.round(m.far * dd * s.buildingDetail), slod: Math.round(m.slod * dd),
    interior: Math.round(m.interior * Math.min(dd, 3)), lightmaps: tier !== 'low',
  };
}
