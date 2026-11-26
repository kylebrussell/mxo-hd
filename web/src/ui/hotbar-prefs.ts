export type Shortcut = { kind: 'ability'; id: number } | { kind: 'item'; slot: number; goid: number };
export interface ShortcutBar {
  rows: number;
  columns: number;
  vertical: boolean;
  visible: boolean;
  slots: (Shortcut | null)[];
}
export interface HotbarPrefs { count: number; locked: boolean; bars: ShortcutBar[] }
export interface HotbarCell { bar: number; slot: number }
export const HOTBAR_KEY = 'mxo-web.hotbars.v1';
export const MAX_BARS = 8;
const int = (n: unknown, min: number, max: number, fallback: number) =>
  typeof n === 'number' && Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
const inRange = (n: unknown, min: number, max: number): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max;

function shortcut(value: unknown): Shortcut | null {
  if (typeof value !== 'object' || !value) return null;
  const v = value as Partial<Extract<Shortcut, { kind: 'ability' }>> | Partial<Extract<Shortcut, { kind: 'item' }>>;
  if (v.kind === 'ability' && inRange(v.id, 1, 4095)) return { kind: v.kind, id: v.id };
  if (v.kind === 'item' && inRange(v.slot, 1, 96) && inRange(v.goid, 1, 0x7ffff)) return { kind: v.kind, slot: v.slot, goid: v.goid };
  return null;
}

export function sanitizeHotbars(raw?: Partial<HotbarPrefs> | null): HotbarPrefs {
  return {
    count: int(raw?.count, 0, MAX_BARS, 0),
    locked: raw?.locked === true,
    bars: Array.from({ length: MAX_BARS }, (_, i) => {
      const b = Array.isArray(raw?.bars) ? raw.bars[i] : undefined;
      return { rows: int(b?.rows, 1, 4, 1), columns: int(b?.columns, 1, 10, 6),
        vertical: b?.vertical === true, visible: b?.visible !== false,
        slots: Array.from({ length: 40 }, (_, i) => shortcut(Array.isArray(b?.slots) ? b.slots[i] : undefined)) };
    }),
  };
}

export function barGrid(bar: ShortcutBar) {
  return { columns: bar.vertical ? bar.rows : bar.columns, rows: bar.vertical ? bar.columns : bar.rows,
    flow: bar.vertical ? 'column' : 'row' };
}

type Inventory = ReadonlyMap<number, { goid: number }>;
type Loadout = ReadonlyMap<number, { id: number }>;
export function shortcutAvailable(value: Shortcut, inventory: Inventory, loadout: Loadout): boolean {
  if (value.kind === 'item') return inventory.get(value.slot)?.goid === value.goid;
  for (const ability of loadout.values()) if (ability.id === value.id) return true;
  return false;
}

export class HotbarStore {
  private p: HotbarPrefs;
  private listeners = new Set<() => void>();
  constructor(private storage?: Pick<Storage, 'getItem' | 'setItem'>) {
    let raw: Partial<HotbarPrefs> | undefined;
    try { raw = JSON.parse(storage?.getItem(HOTBAR_KEY) ?? 'null'); } catch { /* unreadable preferences */ }
    this.p = sanitizeHotbars(raw);
  }
  get prefs(): Readonly<HotbarPrefs> { return this.p; }
  subscribe(f: () => void) { this.listeners.add(f); return () => this.listeners.delete(f); }
  setGlobal(patch: Partial<Pick<HotbarPrefs, 'count' | 'locked'>>) {
    if (this.p.locked && patch.count !== undefined) return;
    this.save(sanitizeHotbars({ ...this.p, ...patch }));
  }
  setBar(bar: number, patch: Partial<Omit<ShortcutBar, 'slots'>>) {
    if (this.p.locked || !inRange(bar, 0, this.p.count - 1)) return;
    this.save(sanitizeHotbars({ ...this.p, bars: this.p.bars.map((b, i) => i === bar ? { ...b, ...patch } : b) }));
  }
  assign(to: HotbarCell, entry: Shortcut | null): boolean {
    if (this.p.locked || !this.validCell(to)) return false;
    const bars = this.copy();
    bars[to.bar].slots[to.slot] = shortcut(entry);
    this.save({ ...this.p, bars });
    return true;
  }
  swap(from: HotbarCell, to: HotbarCell): boolean {
    if (this.p.locked || !this.validCell(from) || !this.validCell(to)) return false;
    const bars = this.copy(), a = bars[from.bar].slots, b = bars[to.bar].slots;
    [a[from.slot], b[to.slot]] = [b[to.slot], a[from.slot]];
    this.save({ ...this.p, bars });
    return true;
  }
  private validCell(cell: HotbarCell) {
    if (!inRange(cell.bar, 0, this.p.count - 1)) return false;
    const bar = this.p.bars[cell.bar];
    return bar.visible && inRange(cell.slot, 0, bar.rows * bar.columns - 1);
  }
  private copy() { return this.p.bars.map((b) => ({ ...b, slots: b.slots.slice() })); }
  private save(p: HotbarPrefs) {
    this.p = p;
    try { this.storage?.setItem(HOTBAR_KEY, JSON.stringify(p)); } catch { /* keep the live setup */ }
    for (const f of this.listeners) f();
  }
}
