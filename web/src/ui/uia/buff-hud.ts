/**
 * Stock BuffsHud.uia self buff bar (`viewbuffshud.cpp` + `CUIWipe`, client.dll 7.6005, ImageBase `0x62000000`):
 *
 *  - `ViewBuffsHud::Setup` (`0x6205e96f..0x6205ea22`): loads `BuffsHud.uia` (`0x60000029`, `BuffHud_List` rect
 *    `252,81 320x109`), configures horizontal grid wrapping at 10 icons per row (`vtable+0x1a4(0xa)` at `0x6205ea18`).
 *  - `CUIListItemIcon` (`0x624366c0..0x6243678c`): creates a 32x32 icon widget (`mov ecx, 0x20` at `0x624366e4`);
 *    `0x621d0f10` -> `0x621d0ee0` sets white untinted colour (`0xffffffff`) and highlight `0` (no green/red CSS frame).
 *  - `ViewBuffsHud::AddItem` (`0x6205e5de..0x6205e65c`): when `duration > 0`, creates a 32x32 `CUIWipe` child (widget
 *    type `0x13`) over the icon, switches it to cover mode (`vtable+0x200(1)` -> `0x6243a0d0` sets `[esi+0x514] = 1`),
 *    and sets `(start, duration)` via `vtable+0x1f8` (`0x6243a3d0`). Untimed buffs get no wipe, and no text countdown
 *    digits are drawn over the icon.
 *  - `CUIWipe::UpdateGeometry` (`0x6243a510..0x6243a61a`) -> `CUIWipe::UpdateCoverQuads` (`0x6243a620..0x6243ab50`):
 *    with `[esi+0x514] = 1`, quadrants `i = 0..3` receive alpha `0x80` (`rgba(0, 0, 0, 0.502)`) once `progress >= i * 0.25`
 *    and `0` otherwise, sweeping counter-clockwise from 12 o'clock (`x = cx - (h/2) * tan(angle)` in Q0 at `0x6243a80c`,
 *    down the left edge in Q1 at `0x6243a98d`). In CSS clockwise `conic-gradient(from 0deg, ...)`, that leaves
 *    `0deg..clearDeg` transparent and `clearDeg..360deg` dark (`clearDeg = (1 - progress) * 360`).
 *  - Stock tooltip (`0x6205e544..0x6205e568` -> `0x621e6310` `InfoID` + `0x621edcb0` + `0x621eb940`):
 *    ability/item name, optional `Ability/MouseOverTextAddition` (`0x62517a80`), then `Upgrades:` (`0x7a000202`) and
 *    `Downgrades:` (`0x7a000203`) lines formatted via `0x7a0001f2` (`"%s (%I%z)%s"`) and `0x7a000219` (`": %gsecs"`),
 *    looking up each stat's name at `abilityKey(stat)` (`0x621ebd1d..0x621ebd2b`) and unit via `Ability/ValueType`
 *    (`0x62517b60` -> `0x62517af0` -> `0x625138e0`: `0=""`, `1="%"`, `2="pts"`, `3="m"`, missing=`" Levels"`).
 */

/** Stock `BuffsHud.uia` (`0x60000029`) `BuffHud_List` 800x600 design rect (`tools/probe-buffshud.ts`). */
export const BUFF_HUD_RECT = { x: 252, y: 81, w: 320, h: 109 } as const;
/** Stock `CUIListItemIcon` / `CUIWipe` icon dimensions in `ViewBuffsHud` (`0x624366e4`, `0x6205e5f4`). */
export const BUFF_ICON_SIZE = 32;
/** Icons per row in `BuffHud_List` (`0x6205ea18: push 0xa`). */
export const BUFF_ROW_ICONS = 10;
/** Stock `CUIWipe` colour: black with alpha `0x80` (`128 / 255 ~= 0.502`, `0x6243a30a..0x6243a31c`). */
export const BUFF_WIPE_COLOR = 'rgba(0, 0, 0, 0.502)';

/** Stock `stringtable_client.stb` IDs used by `0x621edcb0` / `0x621eb940` / `0x625138e0`. */
export const BUFF_TIP_STR = {
  percent: 0x7a0001f3,
  points: 0x7a0001f4,
  meters: 0xc40001b0,
  levels: 0x7a000212,
  upgrades: 0x7a000202,
  downgrades: 0x7a000203,
} as const;

export interface BuffDurationTimer {
  until: number;
  seconds: number;
}

export interface BuffDurationSweep {
  /** Whether the `CUIWipe` cover overlay is active (true for timed buffs). */
  active: boolean;
  /** Elapsed fraction in `[0, 1]` (`0` = fresh buff, `1` = expired). */
  progress: number;
  /** Remaining seconds (`>= 0`). */
  remaining: number;
  /** Clear (remaining) sector angle clockwise from 12 o'clock (`360` -> `0`, quantized to 0.25 deg). */
  clearDeg: number;
  /** CSS background string for `.uia-buff-wipe` (`''` when inactive). */
  background: string;
}

const INACTIVE: BuffDurationSweep = { active: false, progress: 0, remaining: 0, clearDeg: 360, background: '' };

/**
 * Computes the stock `CUIWipe` mode-1 counter-clockwise cover sweep (`0x6243a620`) for a timed buff at `now` (ms).
 * Starts completely clear (`clearDeg = 360`) and darkens counter-clockwise from 12 o'clock as the buff expires.
 */
export function buffDurationSweep(timer: BuffDurationTimer | null | undefined, now: number): BuffDurationSweep {
  if (!timer || !(timer.seconds > 0) || !Number.isFinite(timer.until)) return INACTIVE;
  const totalMs = timer.seconds * 1000;
  const remainingMs = Math.min(totalMs, Math.max(0, timer.until - now));
  const progress = Math.max(0, Math.min(1, 1 - remainingMs / totalMs));
  const clearDeg = Math.round(360 * (1 - progress) * 4) / 4; // 0.25 deg steps (1440 steps)
  const background = clearDeg <= 0
    ? BUFF_WIPE_COLOR
    : clearDeg >= 360
      ? 'transparent'
      : `conic-gradient(from 0deg, transparent 0deg ${clearDeg}deg, ${BUFF_WIPE_COLOR} ${clearDeg}deg 360deg)`;
  return { active: true, progress, remaining: remainingMs / 1000, clearDeg, background };
}

/**
 * Maps GOB `Ability/ValueType` (`0x62517af0` -> `0x625138e0`) to the stock unit suffix string.
 * Missing `ValueType` defaults to `" Levels"` (`0x62517b7b: 0x7a000212`).
 */
export function statValueUnit(valueType: number | undefined, str?: (id: number) => string | undefined): string {
  if (valueType === undefined) return str?.(BUFF_TIP_STR.levels) ?? ' Levels';
  switch (valueType) {
    case 0: return '';
    case 1: return str?.(BUFF_TIP_STR.percent) ?? '%';
    case 2: return str?.(BUFF_TIP_STR.points) ?? 'pts';
    case 3: return str?.(BUFF_TIP_STR.meters) ?? 'm';
    default: return '';
  }
}

const stripColorTags = (s: string) => s.replace(/\{c:[^}]*\}|\{\/c\}/gi, '').trim();

const formatSecs = (s: number) => `${Number(s.toFixed(1))}secs`;

export interface BuffTooltipRecord {
  stat: number;
  value: number;
  seconds?: number;
}

export interface BuffTooltipInput {
  name: string;
  /** Optional `Ability/MouseOverTextAddition` localized text (`0x62517a80`). */
  note?: string;
  records: readonly BuffTooltipRecord[];
  /** Lookup for a stat's localized name + unit (`abilityKey(stat)` `InfoID` + `Ability/ValueType`). */
  statInfo: (stat: number) => { name: string; unit: string } | undefined;
  /** Optional `stringtable_client.stb` lookup for section headers (`Upgrades:` / `Downgrades:`). */
  str?: (id: number) => string | undefined;
}

/**
 * Formats a stock `ViewBuffsHud` tooltip (`0x6205e544..0x6205e568` -> `0x621e6310` + `0x621edcb0` + `0x621eb940`):
 * ability/item name, optional `MouseOverTextAddition`, then `Upgrades:` and `Downgrades:` with resolved stat names
 * and units (skipping `stat === 0` and unresolved stats — never printing raw `stat <id>` debug lines).
 */
export function formatBuffTooltip(input: BuffTooltipInput): string {
  const lines: string[] = [input.name];
  const note = input.note ? stripColorTags(input.note) : '';
  if (note) lines.push(note);

  const upgrades: string[] = [];
  const downgrades: string[] = [];
  for (const r of input.records) {
    if (!r.stat || !r.value) continue;
    const info = input.statInfo(r.stat);
    if (!info?.name) continue;
    const sign = r.value > 0 ? `+${r.value}` : String(r.value);
    const dur = r.seconds && r.seconds > 0 ? `: ${formatSecs(r.seconds)}` : '';
    const line = `${info.name} (${sign}${info.unit})${dur}`;
    if (r.value > 0) upgrades.push(line);
    else downgrades.push(line);
  }

  if (upgrades.length) {
    lines.push(stripColorTags(input.str?.(BUFF_TIP_STR.upgrades) ?? 'Upgrades:'));
    lines.push(...upgrades);
  }
  if (downgrades.length) {
    lines.push(stripColorTags(input.str?.(BUFF_TIP_STR.downgrades) ?? 'Downgrades:'));
    lines.push(...downgrades);
  }
  return lines.join('\n');
}
