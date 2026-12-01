/**
 * Character select with the characters standing in a row, drawn as Stage 3 avatars (src/game/avatars.ts) in the main
 * canvas while no world is loaded. Their looks, best first:
 *   1. the disposable dev server's /dev/rsi (the rsivalues rows of the account, packed as the server packs them:
 *      src/game/rsi-pack.ts);
 *   2. what this browser saw last time the character was in the world (its self-view RSIDescription, kept in
 *      localStorage per proxy and character: a per-viewer convenience, never shared);
 *   3. nothing: the marker stands in.
 * The auth reply lists only handles and ids (AuthHandler), and the margin gives a character's data only by loading it,
 * which marks it in use, so retail-like select data for an unseen character would need a server change (docs/SESSION.md).
 */
import type { AvatarsApi } from './avatars';
import { packRsi } from './rsi-pack';

export interface SelectEntry { charId: number; handle: string; rsi: Uint8Array | null; source: 'dev' | 'cache' | 'none' }

const KEY = (proxy: string, charId: number) => `mxo.rsi.${proxy}.${charId}`;
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (s: string) => new Uint8Array((s.match(/../g) ?? []).map((x) => parseInt(x, 16)));

/** Remembers a character's look (its self-view RSIDescription) for the next select screen. */
export function rememberLook(proxy: string, charId: number, rsi: Uint8Array) {
  try { localStorage.setItem(KEY(proxy, charId), hex(rsi)); } catch { /* storage off: fine */ }
}
function cachedLook(proxy: string, charId: number): Uint8Array | null {
  try { const v = localStorage.getItem(KEY(proxy, charId)); return v ? unhex(v) : null; } catch { return null; }
}

/** The disposable dev server's looks of a user's characters (empty when it isn't one). */
export async function fetchDevRsi(devBase: string, user: string): Promise<Map<number, Uint8Array>> {
  const dev = new Map<number, Uint8Array>();
  try {
    const r = await fetch(`${devBase}/dev/rsi?user=${encodeURIComponent(user)}`);
    if (r.ok) for (const row of (await r.json()) as { charId: number; values: number[] }[]) dev.set(row.charId, packRsi(row.values));
  } catch { /* not a dev server */ }
  return dev;
}

/**
 * The looks of an account's characters (dev endpoint, then the local cache). `devRsi`: a fetchDevRsi already under way
 * (docs/PERF.md: play.ts starts it with the login, so it overlaps the auth round trip).
 */
export async function selectEntries(chars: { charId: number; handle: string }[], o: { proxy: string; devBase?: string; user?: string; devRsi?: Promise<Map<number, Uint8Array>> }): Promise<SelectEntry[]> {
  const dev = o.devRsi ? await o.devRsi : o.devBase && o.user ? await fetchDevRsi(o.devBase, o.user) : new Map<number, Uint8Array>();
  return chars.map((c) => {
    const d = dev.get(c.charId);
    if (d) return { ...c, rsi: d, source: 'dev' as const };
    const k = cachedLook(o.proxy, c.charId);
    return { ...c, rsi: k, source: k ? 'cache' as const : 'none' as const };
  });
}

/** Avatar ids of the lineup (well away from server view ids and play.ts's own -2). */
const BASE_ID = -1000;
/** The stage: world origin, nothing else is drawn while no world is loaded. Feet on y 0, server convention y 95. */
const SPACING = 130;

export class SelectScreen {
  entries: SelectEntry[] = [];
  selected = 0;
  shown = false;

  constructor(private avatars: AvatarsApi) {}

  show(entries: SelectEntry[]) {
    this.hide();
    this.entries = entries;
    this.shown = true;
    entries.forEach((e, i) => this.avatars.set(BASE_ID - i, { kind: 'player', rsi: e.rsi, name: e.handle }));
    this.place();
  }

  hide() {
    if (!this.shown) return;
    this.entries.forEach((_, i) => this.avatars.remove(BASE_ID - i));
    this.shown = false;
  }

  select(i: number) { this.selected = Math.max(0, Math.min(this.entries.length - 1, i)); this.place(); }

  /** Feet on y 0 in a row along x, facing +z (the camera); the selected one a step forward. */
  private place() {
    const n = this.entries.length;
    this.entries.forEach((_, i) => {
      const x = (i - (n - 1) / 2) * SPACING;
      this.avatars.place(BASE_ID - i, [x, 95, i === this.selected ? 60 : 0], 0);
    });
  }

  /** Where the camera stands to see the row (yaw π faces -z). */
  camera(): { pos: [number, number, number]; yaw: number; pitch: number } {
    const n = Math.max(1, this.entries.length);
    return { pos: [0, 150, 260 + n * 70], yaw: Math.PI, pitch: -0.12 };
  }

  /** For checks: each entry's look source and whether its avatar is drawn as a character. */
  info() {
    return this.entries.map((e, i) => ({ handle: e.handle, charId: e.charId, source: e.source, ...(this.avatars.info(BASE_ID - i) ?? {}) }));
  }
}
