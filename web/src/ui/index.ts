/**
 * The in-game HUD, driven by real server traffic only: margin character data (proxy-forwarded, src/net/margin.ts),
 * RPCs (src/net/game.ts) and view lists (src/net/attrs.ts), with names, icons and maps read from the user's install
 * at runtime (src/ui/data.ts). One entry point:
 *
 *   const hud = mountHud(root, client, game);   // after ProxyClient.connect; hud.destroy() before a new client
 *
 * Two views over the same model (core.ts):
 *  - the client's own UI: its .uia layouts and UI art, decoded from the install (src/formats/uia.ts, src/ui/uia/*);
 *  - the Stage 5 CSS HUD (css.ts): used until the install is open, when a layout or its art can't be read, and
 *    always with ?hud=css.
 * Panels: chat, vitals, target (with a nearby list), ability bar and cast bar, and windows for abilities, inventory,
 * team/crew, missions, map and character. Keys (when not typing): Enter chat, Tab next target, Esc clear target,
 * 1–0 ability bar, K abilities, I inventory, P team, J missions, M map, U character.
 */
import type { ProxyClient } from '../net/client';
import { createCore, type HudCore, type HudGame, type HudSend, type WindowName } from './core';
import { mountCssHud, type HudView, type HudSkin, type PanelOptions } from './css';
import { mountUiaHud, loadHudLayouts } from './uia/hud';
// [modules] feature modules of the .uia view register themselves (./uia/modules.ts): Stage 8 missions.
import './uia/missions';
import type { HudState } from './state';
import type { GameData } from './data';
// Stage 8 lane A windows (inventory, abilities, upgrade, loot) register with the .uia HUD on import.
import './items';
import { mountLayoutEditor } from './layout-editor';
import { mountHotbars } from './hotbars';
import { mountReadability } from './readability';

export type { HudGame } from './core';
export type { HudSkin, PanelOptions } from './css';

export interface Hud {
  state: HudState;
  data: GameData;
  core: HudCore;
  /** Which view is showing: the client's .uia layouts, or the CSS fallback. */
  readonly mode: 'uia' | 'css';
  /** Why the .uia view isn't showing (when mode is css). */
  readonly fallbackReason: string;
  /** Test/evidence hooks. */
  send: HudSend;
  toggle(win: WindowName, open?: boolean): void;
  /**
   * Adds another module's panel (combat log, buff bar, damage numbers ...) to whichever view is showing; it follows
   * the css → uia swap. Returns a remover.
   */
  addPanel(id: string, el: HTMLElement, opts: PanelOptions): () => void;
  /** The client's colours, buttons and sprites for such panels; undefined while the CSS view is showing. */
  readonly skin: HudSkin | undefined;
  /** Called after the view changes (css → uia), e.g. to re-skin a panel. */
  onViewChange(f: (mode: 'uia' | 'css') => void): () => void;
  /** [world8 hotbar] The .uia tool bar's panes (Bar 1-10, next / previous, row 2); null on the CSS view. */
  readonly hotbar: import('./uia/hud').UiaHotbar | null;
  /** [parity] PARITY-GAPS #22: Reply Chat / Send Tell To Selected (the stock HUD's chat input; no-ops on the CSS view). */
  replyChat(): void;
  tellSelected(): void;
  toggleLayout(): void;
  destroy(): void;
}

/**
 * docs/PERF.md "Laptop load": with `o.viewAfter` the HUD's state starts now (it follows the server from the first
 * packet) but its view (the DOM: the .uia layouts, or the CSS HUD without them) is built only once that promise
 * settles, i.e. after the player has control. On a 4-core laptop the build is 1.5–2 s of main thread.
 */
/** No HUD yet: the view built after control replaces it (mountHud's viewAfter). */
function emptyView(): HudView {
  return { kind: 'empty' as 'css', toggle() {}, focusChat() {}, layoutFrames: () => [], addPanel() {}, removePanel() {}, destroy() {} };
}

export function mountHud(root: HTMLElement, client: ProxyClient, game: HudGame, o: { viewAfter?: Promise<unknown> } = {}): Hud {
  const core = createCore(client, game);
  const params = new URLSearchParams(location.search);
  const forceCss = params.get('hud') === 'css';
  // until then: no view (panels and window toggles are kept and applied when it's built)
  let view: HudView = o.viewAfter ? emptyView() : mountCssHud(root, core);
  const layout = mountLayoutEditor(() => view.layoutFrames?.() ?? []);
  const showLayout = () => layout.toggle(true);
  root.addEventListener('hud-layout', showLayout);
  let reason = forceCss ? '?hud=css' : 'waiting for the install';
  let destroyed = false;
  let tries = 0;
  const panels = new Map<string, { el: HTMLElement; opts: PanelOptions }>();
  const viewListeners = new Set<(mode: 'uia' | 'css') => void>();

  // The install may open after the HUD is mounted: poll for it, then swap to the .uia view once its layouts load.
  /** Replaces the current view (the empty one, or the CSS HUD) and re-adds the panels. */
  const swap = (next: () => HudView) => install(next());
  const install = (next: HudView, notify = true) => {
    for (const id of panels.keys()) view.removePanel(id);
    view.destroy();
    view = next;
    for (const [id, p] of panels) view.addPanel(id, p.el, p.opts);
    if (notify) for (const f of viewListeners) f(view.kind);
  };
  const cssFallback = () => { if (!destroyed && view.kind === 'empty' as string) swap(() => mountCssHud(root, core)); };
  const tryUia = async () => {
    if (destroyed) return;
    if (forceCss) { cssFallback(); return; }
    if (!game.store) { if (tries++ < 600) setTimeout(tryUia, 500); else cssFallback(); return; }
    try {
      const layouts = await loadHudLayouts(game.store);
      if (destroyed) return;
      // docs/PERF.md "Laptop load": built in steps (src/ui/uia/hud.ts buildUiaHud). The old view goes first (both
      // draw into `root`); until the new one is complete there is none, and panels added meanwhile are kept.
      install(emptyView(), false);
      const next = await mountUiaHud(root, core, layouts);
      if (destroyed) { next.destroy(); return; }
      install(next);
      reason = '';
    } catch (e) {
      reason = 'uia layouts unavailable: ' + (e as Error).message;
      console.warn('[hud]', reason);
      cssFallback();
    }
  };
  if (o.viewAfter) o.viewAfter.then(tryUia, tryUia); else tryUia();

  // Typing in the HUD must not reach the page's movement keys (play.ts listens on window).
  const stop = (e: KeyboardEvent) => { if ((e.target as HTMLElement).matches?.('input, select, textarea')) e.stopPropagation(); };
  root.addEventListener('keydown', stop);
  root.addEventListener('keyup', stop);
  const keys = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    if (e.code === 'F7' && !e.repeat) { e.preventDefault(); layout.toggle(); return; }
    if (layout.active) return;
    if ((e.target as HTMLElement).closest?.('input, select, textarea, [data-mxo-keys="ui"]')) return;
    if (e.code === 'Enter') { e.preventDefault(); document.exitPointerLock?.(); view.focusChat(); return; }
    if (e.code === 'Tab') {
      e.preventDefault();
      const list = core.nearby().filter((x) => x.kind !== 'object');
      if (!list.length) return;
      const i = list.findIndex((x) => x.view === core.state.target);
      core.send.target(list[(i + 1) % list.length].view);
      return;
    }
    if (e.code === 'Escape' && core.state.target != null) { core.send.target(null); return; }
    const digit = /^Digit(\d)$/.exec(e.code);
    if (digit) {
      const i = (Number(digit[1]) + 9) % 10;
      const id = (view as { barAbility?: (i: number) => number | undefined }).barAbility?.(i) ?? core.barAbilities()[i]?.[1].id;
      if (id != null) core.send.cast(id);
      return;
    }
    const win: Record<string, WindowName> = { KeyK: 'abilities', KeyI: 'inventory', KeyP: 'team', KeyJ: 'missions', KeyM: 'map', KeyU: 'character' };
    if (win[e.code]) view.toggle(win[e.code]);
  };
  addEventListener('keydown', keys);

  const hud: Hud = {
    state: core.state, data: core.data, core, send: core.send,
    // the empty view (before the HUD is built after control) reports as the CSS HUD, as the first view always was
    get mode() { return view.kind === 'empty' as string ? 'css' : view.kind; },
    get fallbackReason() { return reason; },
    get hotbar() { return (view as { hotbar?: import('./uia/hud').UiaHotbar }).hotbar ?? null; },
    replyChat: () => view.replyChat?.(),
    tellSelected: () => view.tellSelected?.(),
    toggleLayout: () => layout.toggle(),
    toggle: (w, open) => view.toggle(w, open),
    addPanel(id, el, opts) {
      panels.set(id, { el, opts });
      view.addPanel(id, el, opts);
      return () => { if (panels.get(id)?.el === el) { panels.delete(id); view.removePanel(id); } };
    },
    get skin() { return view.skin; },
    onViewChange(f) { viewListeners.add(f); return () => viewListeners.delete(f); },
    destroy() {
      destroyed = true;
      offReadability(); offHotbars(); layout.destroy(); view.destroy(); core.destroy();
      root.removeEventListener('hud-layout', showLayout);
      removeEventListener('keydown', keys);
      root.removeEventListener('keydown', stop); root.removeEventListener('keyup', stop);
      root.innerHTML = '';
    },
  };
  const offHotbars = mountHotbars(hud);
  const offReadability = mountReadability(root);
  (window as any).mxoHud = hud;
  return hud;
}
