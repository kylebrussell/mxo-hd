/**
 * The player window's experience pips (Player.uia Exp_1..Exp_10), its thin bar (Player_Progress_Experience) and their
 * tooltip, as client.dll's ViewPlayer updates them (0x620e9520, on its attribute-change subobject at +0x64, for change
 * kind 4; ebx = view + 0x64 there, so [ebx+0x74] is Exp_1 = view + 0xd8 and [ebx+0x44] the bar = view + 0xa8):
 *
 *   cap  = expForLevel(51) - 1                     (0x625d86c0(0x33) - 1)
 *   exp >= cap:  pips 10, bar 100, tooltip "Experience" / "XP at Maximum" (0xb2000059 / 0x0200014d)
 *   else:        level = levelForExp(exp) (0x625d81d0), cur = expForLevel(level), next = expForLevel(level + 1)
 *                step = float(next - cur) / 10.0            (stored as a float, 0x620e9629)
 *                prog = float(exp - cur)                    (stored as a float, 0x620e9637)
 *                pips = ftol(prog / step + 1.0)             (0x628706c8 = 10.0, 0x62869248 = 1.0)
 *                bar  = ftol(prog) % ftol(step) * 100 / ftol(step)   (unsigned div, 0x620e9660..0x620e9670)
 *                tooltip "Experience" / "XP %U / %U" (exp, next; 0x600000ef)
 *   Exp_i (i = 0..9) is shown (flags |= 1) when i < pips, else hidden; the bar gets `bar` (vtable +0x1d8, 0..100);
 *   the level label, the bar and every pip get the tooltip (0x62434560).
 *
 * So the first pip is lit from the first point of a level (one pip at exactly the level's experience, as native shows
 * a level-50 character at 296,082,500), and all ten only from the experience cap, not from level 50.
 */

export const EXP_STRINGS = {
  title: 0xb2000059, // "Experience"
  value: 0x600000ef, // "XP %U / %U"
  max: 0x0200014d, // "XP at Maximum"
} as const;

/** The highest level the client's table is read at: the cap is one below its threshold. */
export const EXP_CAP_LEVEL = 51;

/**
 * Total experience for level L (the client's level table; mxo-hd PlayerProgression / ClientDB give the same numbers
 * through 51: 296,082,500 at 50, 314,625,000 at 51): 5·(L−1)·Σ_{k<L} (k < 10 ? 100k² : 1000k).
 */
export function expTotal(level: number): number {
  const L = Math.max(1, Math.floor(level));
  let sum = 0;
  for (let k = 1; k < L; k++) sum += k < 10 ? 100 * k * k : 1000 * k;
  return 5 * (L - 1) * sum;
}

/** The level a total experience is in (0x625d81d0: the last level whose threshold it reaches), 1..EXP_CAP_LEVEL. */
export function levelForExp(exp: number): number {
  let level = 1;
  while (level < EXP_CAP_LEVEL && exp >= expTotal(level + 1)) level++;
  return level;
}

export interface ExpDisplay {
  /** Exp_1..Exp_n shown (0..10). */
  pips: number;
  /** The thin bar, 0..100. */
  bar: number;
  /** null at the cap ("XP at Maximum"). */
  next: number | null;
  atMax: boolean;
}

export function expDisplay(exp: number): ExpDisplay {
  const e = Math.max(0, Math.floor(exp)) >>> 0;
  if (e >= expTotal(EXP_CAP_LEVEL) - 1) return { pips: 10, bar: 100, next: null, atMax: true };
  const level = levelForExp(e);
  const cur = expTotal(level), next = expTotal(level + 1);
  const step = Math.fround((next - cur) / 10);
  const prog = Math.fround(e - cur);
  const pips = Math.trunc(prog / step + 1);
  const stepI = Math.trunc(step), progI = Math.trunc(prog);
  const bar = stepI > 0 ? Math.floor(((progI % stepI) * 100) / stepI) : 0;
  // the client's loop runs over the ten widgets: a float-rounded 11 lights all ten
  return { pips: Math.max(0, Math.min(10, pips)), bar, next, atMax: false };
}

type Str = (id: number, ...args: (string | number)[]) => string | undefined;

/** The tooltip on the level label, the bar and the pips: title, newline, value line. */
export function expTooltip(str: Str, exp: number, d: ExpDisplay = expDisplay(exp)): string {
  const title = str(EXP_STRINGS.title) ?? 'Experience';
  const line = d.atMax ? (str(EXP_STRINGS.max) ?? 'XP at Maximum') : (str(EXP_STRINGS.value, Math.floor(exp), d.next!) ?? `XP ${Math.floor(exp)} / ${d.next}`);
  return title + '\n' + line;
}
