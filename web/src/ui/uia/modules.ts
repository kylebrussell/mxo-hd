/**
 * The .uia HUD's module registry: feature modules (Stage 8: missions, contacts, dialogue, objectives …) that draw
 * the client's own layouts without living inside hud.ts. A module names the extra layouts it needs (loaded and
 * art-preloaded with the HUD's own) and is built every time the uia view is built (it is rebuilt when the bitmap
 * fonts are switched), with a host that gives it the HUD's placement, text and art helpers.
 *
 *   registerUiaModule({ id, layouts: [{ key, rid, root }], build(host) { …; return { windows, render, tick, close } } });
 *
 * Modules may own a HUD window name (WindowName, e.g. 'missions'): the HUD's toggle (keys, compass buttons) then calls
 * the module's own toggle.
 */
import type { UiaLayout, UiaWidget } from '../../formats/uia';
import type { HudCore, WindowName } from '../core';
import type { UiArt } from './art';
import type { UiFonts } from './font';
import type { UiaCtx, UiaView } from './render';

export interface ModuleLayout {
  /** The key the module reads it by (`host.layout(key)`). */
  key: string;
  /** rezmap rid of resource/interface/GUI/layouts/800x600/<file>.uia. */
  rid: number;
  /** A root the layout must have (checked on load, as HUD_LAYOUTS are). */
  root: string;
  file: string;
}

export interface MountOptions {
  /** The placement/prefs id (unique across the HUD). */
  id: string;
  visible?: boolean;
  /** Draggable by its "Move" bar, saved per browser. Default true. */
  movable?: boolean;
  /** Keep a fixed offset from another placed view (as Status_Base follows Status_Common). */
  follow?: { id: string; dx: number; dy: number };
}

export interface UiaModuleHost {
  core: HudCore;
  ctx: UiaCtx;
  art: UiArt;
  fonts: UiFonts | undefined;
  strings: Map<number, string>;
  /** A module layout by key, or one of the HUD's own (HUD_LAYOUTS keys). */
  layout(key: string): UiaLayout | undefined;
  /** Mounts roots (names, or widgets of the layout, e.g. a sub-window used on its own) as a placed view. */
  mount(layout: UiaLayout, roots: (string | UiaWidget)[], o: MountOptions): UiaView;
  /** A view another part of the HUD placed (e.g. 'chat', 'target', 'compass'). */
  view(id: string): UiaView | undefined;
  setVisible(id: string, v: boolean): void;
  isVisible(id: string): boolean;
  /** Re-places a view (after its size changed). */
  place(id: string): void;
  /** Brings a placed view to the front. */
  front(id: string): void;
  /** An inline text in the client's bitmap font (system font when the fonts are off). */
  txt(text: string, color?: string, font?: number): HTMLElement;
  /** A wrapping block of text (client markup {c:RRGGBB} understood). */
  line(text: string, cls?: string, style?: Record<string, string>): HTMLElement;
  /** A button drawn with the client's 104×25 button art. */
  button(label: string, onclick: () => void, w?: number, h?: number): HTMLElement;
  color(name: string, fallback?: string): string;
  /** Opens or closes a HUD window by name (missions, character …). */
  toggle(name: WindowName, open?: boolean): void;
  /** A client string, with printf parameters filled (%s, %U, %I, %i …). */
  str(id: number, ...args: (string | number)[]): string | undefined;
}

export interface ModuleWindow {
  /** The placed view ids it shows (for "which windows are open" and restoring them). */
  ids: string[];
  render(): void;
  /** Own open/close logic (default: show or hide every id). */
  toggle?(open?: boolean): void;
}

export interface UiaModuleInstance {
  windows?: Partial<Record<WindowName, ModuleWindow>>;
  /** On every HUD change (state, install data). */
  render?(): void;
  /** Four times a second (distances, timers). */
  tick?(): void;
  close?(): void;
}

export interface UiaModule {
  id: string;
  layouts: ModuleLayout[];
  build(host: UiaModuleHost): UiaModuleInstance;
}

const modules = new Map<string, UiaModule>();
/** Registers (or replaces, by id) a module; takes effect the next time the uia HUD is built. */
export function registerUiaModule(m: UiaModule) { modules.set(m.id, m); }
export function uiaModules(): UiaModule[] { return [...modules.values()]; }
export function moduleLayouts(): ModuleLayout[] { return uiaModules().flatMap((m) => m.layouts); }
