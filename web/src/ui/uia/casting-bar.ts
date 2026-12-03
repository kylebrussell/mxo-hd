/**
 * Stock `Casting.uia` (`0x5a00000f`) cast bar (`viewcasting.cpp`, client.dll 7.6005, ImageBase `0x62000000`):
 *
 *  - Static CConsoleVars (`0x627c5630..0x627c5716`):
 *      - `CastingProgressColor`  (`0x629e2170`, +0x34 `0x629e21a4`): ARGB `0xffffff00` -> `#ffff00` (yellow)
 *      - `CastingSuccessColor`   (`0x629e21ac`, +0x34 `0x629e21e0`): ARGB `0xff00ff00` -> `#00ff00` (green)
 *      - `CastingInterruptColor` (`0x629e2134`, +0x34 `0x629e2168`): ARGB `0xffff0000` -> `#ff0000` (red)
 *      - `CastingFadeDelay`      (`0x629e2220`, +0x34 `0x629e2254`): `0.3f` s (`0x3e99999a`, 300 ms hold)
 *      - `CastingFadeSpeed`      (`0x629e21e8`, +0x34 `0x629e221c`): `1.0f` s (`0x3f800000`, 1000 ms linear fade)
 *  - `ViewCasting::StartCast` (`0x6205eb10..0x6205eb88`, called from `80 ac` handler `0x62175aeb`):
 *      sets `Casting_Bar` progress to `0` tinted with `CastingProgressColor`, sets `Casting_Text` to the ability's
 *      display name alone (no seconds countdown suffix), and resets `Casting_BG` / `Casting_Text` opacity to 1.
 *  - `ViewCasting::InterruptCast` (`0x6205ebb0..0x6205ec00`, called from `80 ad` handler `0x62175b8a`):
 *      sets `Casting_Text` to `0x5a00002a` ("Interrupted"), fills `Casting_Bar` to `100%` tinted with
 *      `CastingInterruptColor`, holds for `CastingFadeDelay` (300 ms), then fades over `CastingFadeSpeed` (1000 ms).
 *  - `ViewCasting::Update` (`0x6205ec10..0x6205ed21`):
 *      updates `Casting_Bar` smoothly every frame; on completion (`pct > 100`), tints `Casting_Bar` with
 *      `CastingSuccessColor`, holds for `CastingFadeDelay` (300 ms), linearly fades `Casting_BG` / `Casting_Text` /
 *      `Casting_Bar` alpha `1 -> 0` over `CastingFadeSpeed` (1000 ms), and closes view `0x50`.
 *  - `80 ad` interrupt reasons (`0x62175b1c..0x62175ba2`, jump table `0x6217f198`):
 *      `1 -> 0x600000e8`, `2 -> 0x600000eb`, `3 -> 0x600000ea`, `4 -> 0x600000e9`, `5 -> 0x600000ec`,
 *      default `-> 0x600000ed`, posted to System chat (`channel 8`).
 */

/** Stock `Casting_Bar` RGB fill tints (`0x627c5630..0x627c56b6`). */
export const CASTING_COLORS = {
  progress: 0xffff00,
  success: 0x00ff00,
  interrupt: 0xff0000,
} as const;

/** Hold duration at full opacity after completion or interrupt (`CastingFadeDelay = 0.3f`, `0x627c56f7`). */
export const CASTING_FADE_DELAY_MS = 300;
/** Linear fade-out duration from opacity 1 to 0 (`CastingFadeSpeed = 1.0f`, `0x627c56c7`). */
export const CASTING_FADE_SPEED_MS = 1000;

/** Stock `Casting_Text` string ID on interrupt (`0x6205ebbf`: `"Interrupted"`). */
export const CASTING_INTERRUPTED_STR = 0x5a00002a;

/** Stock `80 ad` reason -> `stringtable_client.stb` ID (`0x62175b33..0x62175b6c`, jump table `0x6217f198`). */
export const CAST_INTERRUPT_REASON_STR = {
  1: 0x600000e8,
  2: 0x600000eb,
  3: 0x600000ea,
  4: 0x600000e9,
  5: 0x600000ec,
  default: 0x600000ed,
} as const;

const CAST_INTERRUPT_FALLBACK: Record<number, string> = {
  0x600000e8: 'You move and interrupt your Ability.',
  0x600000e9: 'You interact with an object and interrupt your Ability.',
  0x600000ea: 'You enter combat and interrupt your Ability.',
  0x600000eb: 'You take damage and interrupt your Ability.',
  0x600000ec: 'You interrupt your current Ability to use another Ability.',
  0x600000ed: 'Your Ability is interrupted.',
};

/** Returns the stock `stringtable_client.stb` ID for an `80 ad` cast interrupt reason byte (`0x62175b33`). */
export function castInterruptStringId(reason: number): number {
  switch (reason) {
    case 1: return CAST_INTERRUPT_REASON_STR[1];
    case 2: return CAST_INTERRUPT_REASON_STR[2];
    case 3: return CAST_INTERRUPT_REASON_STR[3];
    case 4: return CAST_INTERRUPT_REASON_STR[4];
    case 5: return CAST_INTERRUPT_REASON_STR[5];
    default: return CAST_INTERRUPT_REASON_STR.default;
  }
}

/** Formats the stock System-chat interruption line for an `80 ad` reason byte (`0x62175b6c`). */
export function castInterruptMessage(reason: number, str?: (id: number) => string | undefined): string {
  const id = castInterruptStringId(reason);
  return str?.(id) ?? CAST_INTERRUPT_FALLBACK[id] ?? CAST_INTERRUPT_FALLBACK[0x600000ed];
}

export interface CastingRecord {
  id: number;
  seconds: number;
  at: number;
  interruptedAt?: number;
  reason?: number;
}

export type CastingPhase = 'idle' | 'casting' | 'success' | 'interrupted' | 'fading';

export interface CastingBarSnapshot {
  visible: boolean;
  phase: CastingPhase;
  /** Bar fill fraction in `[0, 1]`. */
  progress: number;
  /** RGB tint for `Casting_Bar` fill texture (`0xffff00` / `0x00ff00` / `0xff0000`). */
  color: number;
  /** Window opacity in `[0, 1]` (1 during cast & 300 ms hold, linear `1 -> 0` over 1000 ms fade). */
  opacity: number;
  /** True when the bar displays `"Interrupted"` (`0x5a00002a`) rather than the ability name. */
  interrupted: boolean;
}

const HIDDEN: CastingBarSnapshot = {
  visible: false,
  phase: 'idle',
  progress: 0,
  color: CASTING_COLORS.progress,
  opacity: 0,
  interrupted: false,
};

/** Computes the stock `ViewCasting` state at `now` (ms) for `Casting.uia`. */
export function castingBarState(casting: CastingRecord | null | undefined, now: number): CastingBarSnapshot {
  if (!casting) return HIDDEN;
  if (casting.interruptedAt !== undefined) {
    const since = Math.max(0, now - casting.interruptedAt);
    if (since < CASTING_FADE_DELAY_MS) {
      return { visible: true, phase: 'interrupted', progress: 1, color: CASTING_COLORS.interrupt, opacity: 1, interrupted: true };
    }
    const fadeElapsed = since - CASTING_FADE_DELAY_MS;
    if (fadeElapsed < CASTING_FADE_SPEED_MS) {
      return {
        visible: true,
        phase: 'fading',
        progress: 1,
        color: CASTING_COLORS.interrupt,
        opacity: Math.max(0, Math.min(1, 1 - fadeElapsed / CASTING_FADE_SPEED_MS)),
        interrupted: true,
      };
    }
    return HIDDEN;
  }

  if (!(casting.seconds > 0) || !Number.isFinite(casting.at)) return HIDDEN;
  const durationMs = casting.seconds * 1000;
  const elapsed = Math.max(0, now - casting.at);
  if (elapsed < durationMs) {
    return {
      visible: true,
      phase: 'casting',
      progress: Math.max(0, Math.min(1, elapsed / durationMs)),
      color: CASTING_COLORS.progress,
      opacity: 1,
      interrupted: false,
    };
  }
  const sinceDone = elapsed - durationMs;
  if (sinceDone < CASTING_FADE_DELAY_MS) {
    return { visible: true, phase: 'success', progress: 1, color: CASTING_COLORS.success, opacity: 1, interrupted: false };
  }
  const fadeElapsed = sinceDone - CASTING_FADE_DELAY_MS;
  if (fadeElapsed < CASTING_FADE_SPEED_MS) {
    return {
      visible: true,
      phase: 'fading',
      progress: 1,
      color: CASTING_COLORS.success,
      opacity: Math.max(0, Math.min(1, 1 - fadeElapsed / CASTING_FADE_SPEED_MS)),
      interrupted: false,
    };
  }
  return HIDDEN;
}
