import { CHAT_STREAMS } from './prefs';

export const READABILITY_KEY = 'mxo-web.readability.v1';
export const COMBAT_TEXT_KINDS = ['outgoing', 'incoming', 'heal', 'miss', 'xp'] as const;
export type CombatTextKind = typeof COMBAT_TEXT_KINDS[number];
export type PlateRelation = 'friendly' | 'hostile' | 'neutral';
export interface ChatTab { name: string; streams: string[] }
export interface ReadabilityPrefs {
  combat: { enabled: boolean; size: number; show: Record<CombatTextKind, boolean> };
  plates: { distance: number; health: boolean; friendly: boolean; hostile: boolean; npc: boolean; targetOfTarget: boolean };
  chat: { timestamps: boolean; size: number; tabs: ChatTab[]; active: string };
  textScale: number;
  safePalette: boolean;
  /**
   * The client's PlayerProgressBarText option: the numbers over the player window's bars. Off by default, as in
   * client.dll (src/ui/uia/player-vitals.ts).
   */
  playerBarText: boolean;
}

const streamIds = new Set(CHAT_STREAMS.map(({ id }) => id));
const limit = (n: unknown, min: number, max: number, fallback: number) =>
  typeof n === 'number' && Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;

export function sanitizeReadability(raw?: Partial<ReadabilityPrefs> | null): ReadabilityPrefs {
  const c = raw?.combat, p = raw?.plates, h = raw?.chat;
  const tabs: ChatTab[] = [];
  const names = new Set<string>();
  for (const tab of Array.isArray(h?.tabs) ? h.tabs.slice(0, 8) : []) {
    const name = typeof tab?.name === 'string' ? tab.name.trim().slice(0, 24) : '';
    if (!name || names.has(name.toLowerCase()) || name.toLowerCase() === 'all') continue;
    const streams = Array.isArray(tab.streams) ? [...new Set(tab.streams.filter((s) => streamIds.has(s)))] : [];
    if (!streams.length) continue;
    tabs.push({ name, streams });
    names.add(name.toLowerCase());
  }
  return {
    combat: { enabled: c?.enabled !== false, size: limit(c?.size, 10, 40, 20),
      show: { outgoing: c?.show?.outgoing !== false, incoming: c?.show?.incoming !== false,
        heal: c?.show?.heal !== false, miss: c?.show?.miss !== false, xp: c?.show?.xp !== false } },
    plates: { distance: limit(p?.distance, 5, 120, 60), health: p?.health === true,
      friendly: p?.friendly !== false, hostile: p?.hostile !== false, npc: p?.npc !== false,
      targetOfTarget: p?.targetOfTarget !== false },
    chat: { timestamps: h?.timestamps !== false, size: limit(h?.size, 9, 22, 11),
      tabs, active: tabs.find((t) => t.name === h?.active)?.name ?? '' },
    textScale: limit(raw?.textScale, 0.75, 1.6, 1), safePalette: raw?.safePalette === true,
    playerBarText: raw?.playerBarText === true,
  };
}

export class ReadabilityStore {
  private current: ReadabilityPrefs;
  private listeners = new Set<(prefs: ReadabilityPrefs) => void>();
  constructor(private storage?: Pick<Storage, 'getItem' | 'setItem'>) {
    let saved: Partial<ReadabilityPrefs> | undefined;
    try { saved = JSON.parse(storage?.getItem(READABILITY_KEY) ?? 'null'); } catch { /* unreadable preferences */ }
    this.current = sanitizeReadability(saved);
  }
  get prefs() { return this.current; }
  set(values: Partial<ReadabilityPrefs>) {
    this.current = sanitizeReadability({ ...this.current, ...values });
    try { this.storage?.setItem(READABILITY_KEY, JSON.stringify(this.current)); } catch { /* keep the in-page changes */ }
    for (const listener of this.listeners) listener(this.current);
  }
  subscribe(listener: (prefs: ReadabilityPrefs) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

let instance: ReadabilityStore | undefined;
export function readabilityPrefs() {
  if (instance) return instance;
  let storage: Storage | undefined;
  try { storage = globalThis.localStorage; } catch { /* storage may be blocked */ }
  return instance = new ReadabilityStore(storage);
}

export function chatStream(channel: string) {
  if (channel === 'emote') return 'area';
  if (channel === 'modal') return 'broadcast';
  return streamIds.has(channel) ? channel : 'system';
}

export function activeChatTab(prefs: ReadabilityPrefs['chat']) {
  return prefs.tabs.find(({ name }) => name === prefs.active);
}

export function chatTimestamp(at: number, enabled: boolean): string {
  return enabled ? new Date(performance.timeOrigin + at).toTimeString().slice(0, 5) + ' ' : '';
}

export function showCombatText(p: ReadabilityPrefs['combat'], kind: CombatTextKind): boolean {
  return p.enabled && p.show[kind];
}

export function healAmount(previous: number | undefined, health: number): number {
  return previous !== undefined && previous > 0 && health > previous ? health - previous : 0;
}

export function showPlate(p: ReadabilityPrefs['plates'], isNpc: boolean, relation: PlateRelation): boolean {
  return (!isNpc || p.npc) && (relation === 'neutral' || p[relation]);
}

export function readableColor(relation: PlateRelation, levelDifference = 0) {
  if (relation === 'friendly') return '#56b4e9';
  if (relation === 'hostile') return levelDifference >= 3 ? '#ffc166' : levelDifference <= -3 ? '#f0e442' : '#e69f00';
  return '#e3e3e3';
}
