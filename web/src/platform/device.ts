/**
 * Device class and first-run defaults for small and low-end devices: phones and tablets start on the Classic render
 * preset (the cheapest, closest to the original) with a HUD scale that fits the 800×600 layouts on the screen.
 * Applied once, only while the player has no saved graphics settings, so a player's own choice always wins.
 */
import { STORAGE_KEY, type SettingsStore } from '../render/settings';

export interface DeviceInfo { mobile: boolean; touch: boolean; small: boolean; width: number; height: number }

export function deviceInfo(): DeviceInfo {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  let coarse = false;
  try { coarse = matchMedia('(pointer: coarse)').matches; } catch { /* no matchMedia */ }
  const touch = coarse || (typeof navigator !== 'undefined' && (navigator.maxTouchPoints ?? 0) > 1);
  const width = typeof innerWidth === 'number' ? innerWidth : 0, height = typeof innerHeight === 'number' ? innerHeight : 0;
  const small = Math.min(width, height) < 600;
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (touch && small);
  return { mobile, touch, small, width, height };
}

/**
 * HUD scale for a small screen: the client's layouts are 800×600 design px, so fit that box (never above 1, never
 * under the settings' 0.5 floor), in 0.05 steps.
 */
export function smallScreenUiScale(width: number, height: number): number {
  const s = Math.min(1, width / 800, height / 600);
  return Math.max(0.5, Math.floor(s * 20) / 20);
}

/** First run on a mobile device: Classic preset and a fitting HUD scale. Returns what it did, or null. */
export function applyMobileDefaults(store: SettingsStore, dev = deviceInfo(), storage: Pick<Storage, 'getItem'> | undefined = safeStorage()): { preset: string; uiScale: number } | null {
  if (!dev.mobile) return null;
  if (storage?.getItem(STORAGE_KEY)) return null; // the player has chosen before
  const uiScale = smallScreenUiScale(dev.width, dev.height);
  store.usePreset('classic');
  store.set({ uiScale });
  return { preset: 'classic', uiScale };
}

/** Has this browser saved graphics settings (a player's choice, or an earlier first-run default)? */
export function hasSavedSettings(storage: Pick<Storage, 'getItem'> | undefined = safeStorage()): boolean {
  try { return !!storage?.getItem(STORAGE_KEY); } catch { return false; }
}

function safeStorage() { try { return typeof localStorage !== 'undefined' ? localStorage : undefined; } catch { return undefined; } }
