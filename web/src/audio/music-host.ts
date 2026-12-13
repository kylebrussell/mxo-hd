/**
 * [world8 music] The ambient music engine (src/audio/music.ts) fed from the play page: the scene, the sector's music
 * group (the .metr's Boundary/Info/Music Group, src/formats/metr-props.ts), indoors, night (the sky) and combat. A
 * volume slider and mute are added to the HUD's options window; mxoPlay.music is the engine for checks.
 */
import type { AssetStore } from '../assets';
import { musicGroups } from '../formats/metr-props';
import { MusicEngine, buildMusicSettings } from './music';
import type { MusicScene } from './music-plan';

export interface MusicHost {
  store(): AssetStore | undefined;
  log(s: string): void;
  scene(): MusicScene;
  /** The .metr of the world we are in (null outside one). */
  metr(): string | null;
  /** The sector index under us. */
  sector(): number | null;
  indoors(): boolean;
  night(): boolean;
  combat(): boolean;
  /** Where the HUD mounts (the options window is found inside it). */
  uiRoot: HTMLElement;
}

export function mountMusic(h: MusicHost) {
  let engine: MusicEngine | null = null;
  let engineFor: AssetStore | undefined;
  let creating: Promise<MusicEngine | null> | null = null;
  const groups = new Map<string, Promise<Map<number, string>>>();
  let groupMap: Map<number, string> | null = null;
  let groupFor: string | null = null;

  const inject = (root: Element) => {
    if (!engine || !root.childElementCount || root.querySelector('.mxo-music-settings')) return;
    const box = buildMusicSettings(engine);
    Object.assign(box.style, { margin: '4px 2px', color: '#d8f5da', pointerEvents: 'auto' });
    root.prepend(box);
  };
  const onOptions = (e: Event) => {
    const el = e.target as Element | null;
    if (el?.classList.contains('uia-options')) inject(el);
  };
  h.uiRoot.addEventListener('mxo-options', onOptions);

  const ensure = () => {
    const store = h.store();
    if (!store || (engine && engineFor === store) || creating) return;
    creating = MusicEngine.create(store, { log: h.log }).then((e) => {
      engine?.dispose();
      engine = e; engineFor = store;
      h.log(`music: ${e.mfb.themes.size} themes, ${e.mfb.groups.size} music groups (context ${e.contextState})`);
      const el = h.uiRoot.querySelector('.uia-options');
      if (el) inject(el);
      return e;
    }, (err) => { h.log(`music unavailable: ${(err as Error).message}`); return null; }).finally(() => { creating = null; });
  };

  const groupOf = (): string | null => {
    const metr = h.metr(), store = h.store();
    if (!metr || !store) return null;
    if (groupFor !== metr) {
      groupFor = metr; groupMap = null;
      let p = groups.get(metr);
      if (!p) { p = store.readPath(metr).then(musicGroups).catch(() => new Map()); groups.set(metr, p); }
      void p.then((m) => { if (groupFor === metr) groupMap = m; });
    }
    const s = h.sector();
    return s === null || !groupMap ? null : groupMap.get(s) ?? null;
  };

  const timer = setInterval(() => {
    ensure();
    if (!engine) return;
    const scene = h.scene();
    engine.set({ scene, group: scene === 'world' ? groupOf() : null, indoors: h.indoors(), night: h.night(), combat: h.combat() });
  }, 200);

  return {
    get engine() { return engine; },
    /** Wait for the engine (checks). */
    ready: async () => { ensure(); if (creating) await creating; return engine; },
    groupOf,
    dispose() { clearInterval(timer); h.uiRoot.removeEventListener('mxo-options', onOptions); engine?.dispose(); engine = null; },
  };
}
