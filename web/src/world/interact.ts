/**
 * The shared "use" hook for things in the world that aren't static doors, booths or panels (those stay in
 * objects.ts / play.ts): mission NPCs and objects (Stage 8 lane B, src/game/mission-mount.ts), and props drawn by
 * other modules (lane D's src/world/props.ts can register its usable props here the same way).
 *
 *   const off = registerUsables((feet) => [{ id, kind, pos, reach, use: () => … }]);
 *   const u = nearestUsable(feet);   // what E would use, highest priority first, then nearest within its reach
 *
 * A provider returns what it offers around the player's feet; nothing here sends anything itself.
 */
type V3 = [number, number, number];

export interface Usable {
  /** Unique across providers, e.g. `mission-npc-49`. */
  id: string;
  /** What it is, for logs and menus: 'mission-npc', 'mission-object', 'prop' … */
  kind: string;
  pos: V3;
  /** World units within which it can be used (the client's own reach check: "Target is out of range."). */
  reach: number;
  /** Higher wins over nearer (default 0). A targeted mission NPC uses 10. */
  priority?: number;
  label?: string;
  verb?: string;
  use(): void;
}
export type UsableProvider = (feet: V3) => Usable[];

const providers = new Set<UsableProvider>();
export function registerUsables(p: UsableProvider): () => void { providers.add(p); return () => providers.delete(p); }

/** Everything usable from here, best first (priority, then distance); only those within their reach. */
export function usablesNear(feet: V3): (Usable & { d: number })[] {
  const out: (Usable & { d: number })[] = [];
  for (const p of providers) {
    let list: Usable[] = [];
    try { list = p(feet); } catch (e) { console.warn('[interact]', e); }
    for (const u of list) {
      const d = Math.hypot(u.pos[0] - feet[0], u.pos[2] - feet[2]);
      if (d <= u.reach && Math.abs(u.pos[1] - feet[1]) < 300) out.push({ ...u, d });
    }
  }
  return out.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.d - b.d);
}
export const nearestUsable = (feet: V3) => usablesNear(feet)[0] ?? null;
