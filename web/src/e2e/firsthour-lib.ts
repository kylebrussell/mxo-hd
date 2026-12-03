/** ?e2e=firsthour's checks that need no page (src/e2e/firsthour.ts; tests/firsthour.test.ts). */
type V3 = [number, number, number];

/** Where the client's problem list stood: a new client (after the relog) starts a new list. */
export interface ProblemMark { owner: unknown; seen: number }
/** The problems added since `mark` (all of them when the client changed), and the new mark. */
export function problemsSince(mark: ProblemMark | null, owner: unknown, list: readonly string[]): { problems: string[]; mark: ProblemMark } {
  const from = mark && mark.owner === owner ? Math.min(mark.seen, list.length) : 0;
  return { problems: list.slice(from), mark: { owner, seen: list.length } };
}

/** The hardline trip to take from `logical`: Richland goes to Downtown (South Vauxton), anywhere else to Richland (Mara). */
export function otherDistrict(logical: number | null): { logical: number; hardline: number } {
  return logical === 1 ? { logical: 2, hardline: 7 } : { logical: 1, hardline: 152 };
}

/** Vendor stock we can pay for, cheapest first (ties by GOID, so runs pick the same item). */
export function affordable(stock: { goid: number; price: number }[], money: number): { goid: number; price: number }[] {
  return stock.filter((s) => s.price > 0 && s.price <= money).sort((a, b) => a.price - b.price || a.goid - b.goid);
}

/** What must survive a relog. */
export interface Persisted {
  district: number | null; pos: V3 | null;
  /** `slot:goid:count`, sorted: the bag and the worn items. */
  items: string[];
  info: number; exp: number; level: number;
  mission: string | null;
}
/** The differences between two snapshots (empty when everything persisted); positions within `tolerance` units match. */
export function persistedDiff(a: Persisted, b: Persisted, tolerance = 1): string[] {
  const d: string[] = [];
  if (a.district !== b.district) d.push(`district ${a.district} -> ${b.district}`);
  if (!a.pos || !b.pos) d.push('no position');
  else {
    const far = Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1], a.pos[2] - b.pos[2]);
    if (far >= tolerance) d.push(`position moved ${far.toFixed(1)}`);
  }
  const gone = a.items.filter((x) => !b.items.includes(x)), added = b.items.filter((x) => !a.items.includes(x));
  if (gone.length || added.length) d.push(`items -[${gone.join(' ')}] +[${added.join(' ')}]`);
  for (const k of ['info', 'exp', 'level', 'mission'] as const) if (a[k] !== b[k]) d.push(`${k} ${a[k]} -> ${b[k]}`);
  return d;
}
