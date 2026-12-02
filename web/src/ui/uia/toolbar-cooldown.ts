/**
 * Stock ToolBar.uia hotbar cooldown radial sweep (`CUIWipe`, widget type `0x13`) from client.dll 7.6005
 * (`viewtoolbar.cpp` + `CUIWipe`, ImageBase `0x62000000`):
 *
 *  - `ViewToolBar::Setup` (`0x621064c7..0x62106504`): creates one `CUIWipe` child per slot (`Image_Icon1..10`,
 *    `Image_Icon1_alt..10_alt`) at the icon's exact 32x32 rect (underneath `Image_Number*`), initially hidden.
 *  - `CUIWipe::CUIWipe` (`0x6243a2d0..0x6243a36f`): fills RGBA `(0, 0, 0, 0x80)` (`rgba(0, 0, 0, 0.502)`) with
 *    reveal mode (`[esi+0x514] = 0`).
 *  - `ViewToolBar::UpdateSlot` (`0x62104654..0x621046be`): while `duration > 0` and `start + duration > now`, shows
 *    the wipe (`SetFlags(1)`), sets forward direction (`vtable+0x1ec(0)` -> `[esi+0x434] = 0`), and passes
 *    `(start, duration)` to `vtable+0x1f8` (`0x6243a3d0`); otherwise hides it (`ClearFlags(1)`).
 *  - `CUIWipe::UpdateGeometry` (`0x6243a510..0x6243a61a`) -> `CUIWipe::UpdateRevealQuads` (`0x6243af90..0x6243b24d`):
 *    `progress = clamp((now - start) / duration, 0, 1)`. Starts at 12 o'clock and uncovers counter-clockwise
 *    (`angle = progress * 2pi`, `x = cx - (h/2) * tan(angle)` in quadrant 1, moving down the left edge in quadrant 2),
 *    leaving the remaining `(1 - progress) * 360` deg clockwise from 12 o'clock covered by `rgba(0, 0, 0, 0.502)`.
 */

/** Stock CUIWipe overlay colour: black with alpha `0x80` (`128 / 255 ~= 0.502`, `0x6243a30a..0x6243a31c`). */
export const COOLDOWN_WIPE_COLOR = 'rgba(0, 0, 0, 0.502)';

export interface CooldownTimer {
  until: number;
  seconds: number;
}

export interface CooldownSweep {
  /** Whether the CUIWipe overlay is visible. */
  active: boolean;
  /** Elapsed fraction in `[0, 1]` (`0` = just started, `1` = finished). */
  progress: number;
  /** Remaining seconds (`>= 0`). */
  remaining: number;
  /** Remaining dark wedge angle in degrees (`360` -> `0`, quantized to 0.25 deg). */
  remainDeg: number;
  /** CSS background string for `.uia-cd-wipe` (`''` when inactive). */
  background: string;
}

const INACTIVE: CooldownSweep = { active: false, progress: 1, remaining: 0, remainDeg: 0, background: '' };

/** Computes the stock `CUIWipe` counter-clockwise reveal sweep for a hotbar cooldown timer at `now` (ms). */
export function cooldownSweep(cd: CooldownTimer | undefined, now: number): CooldownSweep {
  if (!cd || !(cd.seconds > 0) || !Number.isFinite(cd.until) || cd.until <= now) return INACTIVE;
  const totalMs = cd.seconds * 1000;
  const remainingMs = Math.min(totalMs, Math.max(0, cd.until - now));
  if (remainingMs <= 0) return INACTIVE;
  const progress = Math.max(0, Math.min(1, 1 - remainingMs / totalMs));
  const remainDeg = Math.round(360 * (1 - progress) * 4) / 4; // 0.25 deg precision (1440 steps)
  if (remainDeg <= 0) return INACTIVE;
  const background = remainDeg >= 360
    ? COOLDOWN_WIPE_COLOR
    : `conic-gradient(from 0deg, ${COOLDOWN_WIPE_COLOR} 0deg ${remainDeg}deg, transparent ${remainDeg}deg 360deg)`;
  return { active: true, progress, remaining: remainingMs / 1000, remainDeg, background };
}
