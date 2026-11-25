/**
 * The .uia HUD's window registry: other modules add whole windows (their own .uia layouts, data bindings and keys)
 * without editing hud.ts. A module registers once at import time; every uia HUD that is built afterwards (and every
 * rebuild, e.g. when the bitmap fonts are toggled) loads its layouts with the HUD's own and calls `build(host)`.
 *
 *   registerUiaModule({ id: 'items', layouts: { loot: { rid, file, root } }, build(host) { ...; return { render, close } } });
 */
import type { UiaLayout } from '../../formats/uia';
import type { HudCore } from '../core';
import type { UiArt } from './art';
import type { UiFonts } from './font';
import type { UiaCtx, UiaView } from './render';

export interface UiaLayoutDef { rid: number; file: string; root: string }

/** What hud.ts lends a module: its placement, art, fonts, text helpers and window toggling. */
export interface UiaHost {
  core: HudCore;
  ctx: UiaCtx;
  art: UiArt;
  /** The bitmap fonts, when they are on. */
  fonts?: UiFonts;
  /** A layout by key: a module's own (its `layouts`) or one of the HUD's (HUD_LAYOUTS keys). */
  layout(key: string): UiaLayout | undefined;
  /** Places a layout's roots as a window (as the HUD's own): SnapTo anchoring, dragging by its Move bar, saved positions. */
  mount(key: string, roots?: string[], visible?: boolean, id?: string, movable?: boolean): UiaView | undefined;
  /** A window already placed (the HUD's or a module's) by its id, e.g. 'statusCommon'. */
  view(id: string): UiaView | undefined;
  setVisible(id: string, v: boolean): void;
  isVisible(id: string): boolean;
  /** Inline text in the client's font (system font when the bitmap fonts are off). */
  txt(text: string, color?: string, font?: number): HTMLElement;
  /** A wrapping block of text. */
  line(text: string, cls?: string, style?: Record<string, string>): HTMLElement;
  /** A button with the client's 104×25 button art. */
  button(label: string, onclick: () => void, w?: number, h?: number): HTMLElement;
  /** A colormap.xml colour by name. */
  color(name: string, fallback?: string): string;
  /** Opens or closes a window by name (the HUD's or a module's). */
  toggle(name: string, open?: boolean): void;
  /** Registers a toggleable window: its placed ids and its render function (called on every state change while open). */
  addWindow(name: string, ids: string[], render: () => void, onToggle?: (open: boolean) => boolean | void): void;
}

export interface UiaModuleInstance {
  /** Called (batched to a frame) on every HUD state change, and on the HUD's 250 ms tick. */
  render?(): void;
  tick?(): void;
  close?(): void;
}

export interface UiaModule {
  id: string;
  /** Layouts to load (and whose art to preload) with the HUD's own; a missing one is skipped with a warning. */
  layouts?: Record<string, UiaLayoutDef>;
  build(host: UiaHost): UiaModuleInstance | void;
}

export const uiaModules: UiaModule[] = [];
export function registerUiaModule(m: UiaModule) {
  const i = uiaModules.findIndex((x) => x.id === m.id);
  if (i >= 0) uiaModules[i] = m; else uiaModules.push(m);
}
