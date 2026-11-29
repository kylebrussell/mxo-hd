/**
 * Shared steps of the ability e2es (`?e2e=opener`, `?e2e=throws`): load / unload abilities one root at a time, raise
 * the character's level with the dev server's `?addexp`, and wait.
 */
import type { Hud } from '../ui';

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until<T>(f: () => T | undefined | null | false, ms: number, step = 100): Promise<T | undefined> {
  const end = performance.now() + ms;
  for (;;) { const v = f(); if (v) return v; if (performance.now() > end) return undefined; await sleep(step); }
}

/** Total experience at a level (hds PlayerProgression.ExperienceForLevel). */
export function experienceForLevel(level: number) {
  let total = 0;
  for (let k = 1; k < level; k++) total += k < 10 ? 100 * k * k : 1000 * k;
  return total * 5 * Math.max(0, level - 1);
}

/** Ability memory at a level (hds AbilityMemory.Capacity). */
export const MEMORY_AT_LEVEL = [0, 16, 24, 27, 30, 33, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50,
  51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 62, 64, 66, 68, 70, 72, 74, 76, 78, 80, 82, 84, 86, 88, 90, 92, 94, 96, 98, 100];

/**
 * Raises the character to `level` with `?addexp` (MXO_DEV_COMMANDS=1: PlayerRewards.GrantExperience, the normal path:
 * level-ups, health and memory). Adds the level's total, which from level 10 lands on that level (not the next).
 */
export async function raiseLevel(hud: Hud, chat: (t: string) => void, level: number) {
  const st = hud.state, from = st.self.level;
  if (from >= level) return { from, to: from };
  chat(`?addexp ${experienceForLevel(level)}`);
  await until(() => st.self.level >= level, 8000);
  await sleep(500);
  return { from, to: st.self.level };
}

export function abilities(hud: Hud) {
  const st = hud.state;
  const loadedIds = () => new Set([...st.loaded.values()].map((a) => a.id));
  const loadedSlot = (id: number) => [...st.loaded].find(([, a]) => a.id === id)?.[0];
  const known = (id: number) => st.known.find((k) => k.id === id && (k.descriptor >>> 0) >= 0x80000000);
  /** One root at a time, in order (prerequisites first); returns what didn't load. */
  const load = async (ids: number[]) => {
    const failed: { id: number; why: string }[] = [];
    for (const id of ids) {
      if (loadedIds().has(id)) continue;
      const k = known(id);
      if (!k) { failed.push({ id, why: 'not owned' }); continue; }
      const chat0 = st.chat.length;
      hud.send.load(id, k.level, k.slot);
      const ok = await until(() => loadedIds().has(id), 4000);
      if (!ok) failed.push({ id, why: st.chat.slice(chat0).map((x) => x.line.text).filter(Boolean).join(' | ') || 'no answer' });
    }
    return failed;
  };
  /** Dependants first (the reverse of a load order). */
  const unload = async (ids: number[]) => {
    for (const id of [...ids].reverse()) {
      const slot = loadedSlot(id);
      if (slot === undefined) continue;
      hud.send.unload(id, slot);
      await until(() => !loadedIds().has(id), 3000);
    }
  };
  /** Unloads everything not in `keep` (Awakened 2 stays), most recently loaded first. */
  const unloadExcept = async (keep: number[]) => {
    const k = new Set([2, ...keep]);
    await unload([...st.loaded.values()].map((a) => a.id).filter((id) => !k.has(id)));
  };
  return { loadedIds, load, unload, unloadExcept };
}
