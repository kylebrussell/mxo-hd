/**
 * [parity] PARITY-GAPS #26: /hardline (0x02000147). client.dll's handler 0x6223ebd0 calls 0x621c6930: the synchronized
 * hardline nearest the player (0x621c45d0), the previous such waypoint removed (0x6223b1f0) and a new one made at it
 * (0x6223ba20), then a MessageBox (0x6223cfc0) titled "Operator" (0x26000014) saying "The closest synchronized hardline
 * is %s.  I've created a waypoint for you to follow." (0x02000141), or "... is %s in %s. ..." (0x02000142): the
 * st_hardlinenames entry is split at its first '.' (0x621c6a08), "Richland.Mara (Central)" giving "Mara (Central) in
 * Richland"; a name without a '.' takes the first form. Every hardline the server lists counts as synchronized (it keeps
 * no per-player sync).
 */
type V3 = [number, number, number];

export const OPERATOR_STR = { title: 0x26000014, nearest: 0x02000141, nearestIn: 0x02000142 } as const;
const FALLBACK: Record<number, string> = {
  [OPERATOR_STR.title]: 'Operator',
  [OPERATOR_STR.nearest]: "The closest synchronized hardline is %s.  I've created a waypoint for you to follow.",
  [OPERATOR_STR.nearestIn]: "The closest synchronized hardline is %s in %s.  I've created a waypoint for you to follow.",
};
type Str = (id: number) => string | undefined;
export const operatorStr = (id: number, str?: Str) => str?.(id) ?? FALLBACK[id] ?? '';
export function nearestHardlineText(fullName: string, str?: Str): string {
  const dot = fullName.indexOf('.');
  const name = dot >= 0 ? fullName.slice(dot + 1) : fullName, neighborhood = dot > 0 ? fullName.slice(0, dot) : '';
  const args = neighborhood ? [name, neighborhood] : [name];
  let i = 0;
  return operatorStr(neighborhood ? OPERATOR_STR.nearestIn : OPERATOR_STR.nearest, str).replace(/%s/g, () => args[i++] ?? '');
}

/** The nearest of `list` to `feet` (x/z), or null. */
export function nearestOf<T extends { pos: readonly number[] }>(list: readonly T[], feet: readonly number[]): T | null {
  let best: T | null = null, bd = Infinity;
  for (const h of list) { const d = Math.hypot(h.pos[0] - feet[0], h.pos[2] - feet[2]); if (d < bd) { bd = d; best = h; } }
  return best;
}

export interface HardlineSpot { name: string; pos: V3 }
