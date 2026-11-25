/**
 * Picking an interlock exchange locally. The live game doesn't need this: the server names every move in its round
 * entries (mxo-hd CombatAnimations.Choose picks static tactic exchanges from the same ILDB). It is for previews,
 * offline playback and tests, and mirrors the server's choice:
 *   - groups `<style><tactic> vs <style><tactic>:<kind>:<code>`, e.g. `SS vs SP:Hit:HM`, `SP vs SS:Dodged:MM`,
 *     `SS vs SP:Finishing Moves:HM`; the code is the result, aggressor first (H hit, M miss);
 *   - the aggressor (first slot) is the round's winner;
 *   - only `static` moves (the in-place variants; the others need the DistanceRule's movement) unless none exist;
 *   - opening transitions from `Stand Transitions:To <style>` (`Trans Stand-<style><tactic>`).
 * Letters: styles S Self-Defense, A Aikido, K Karate, W Kung-Fu, M Muay Thai, T Tai Chi, P Pistol, R Rifle, G SubM,
 * D DualWeapon; tactics S Speed, P Power, D Grab ("defense" in the ILDB), B Block.
 */
import { IlMove, Ildb, exchangeMoves, standTransitions } from '../formats/ilb';
import { Tactic } from '../net/combat';

export const TACTIC_LETTER: Record<Tactic, string> = { [Tactic.Speed]: 'S', [Tactic.Power]: 'P', [Tactic.Grab]: 'D', [Tactic.Block]: 'B' };

export type ExchangeOutcome = 'HH' | 'HM' | 'MH' | 'MM';

export interface ExchangeChoice { group: string; move: IlMove }

/** Result code of a round seen from the winner (aggressor) first. */
export function outcomeCode(aggressorHits: boolean, defenderHits: boolean): ExchangeOutcome {
  return `${aggressorHits ? 'H' : 'M'}${defenderHits ? 'H' : 'M'}` as ExchangeOutcome;
}

export function chooseExchange(db: Ildb, aggressor: { style: string; tactic: Tactic }, defender: { style: string; tactic: Tactic },
  outcome: ExchangeOutcome, opts: { finishing?: boolean; pick?: (n: number) => number; fallbackStyle?: string } = {}): ExchangeChoice | undefined {
  const pick = opts.pick ?? ((n: number) => Math.floor(Math.random() * n));
  const pairs = [
    `${aggressor.style}${TACTIC_LETTER[aggressor.tactic]} vs ${defender.style}${TACTIC_LETTER[defender.tactic]}`,
    `${opts.fallbackStyle ?? 'S'}${TACTIC_LETTER[aggressor.tactic]} vs ${opts.fallbackStyle ?? 'S'}${TACTIC_LETTER[defender.tactic]}`,
  ];
  for (const pair of pairs) {
    const all = exchangeMoves(db, pair, false).filter((m) => m.groupName.endsWith(':' + outcome) || (outcome === 'MM' && /:Dodged:MM$/.test(m.groupName)));
    const wanted = all.filter((m) => /:Finishing Moves:/.test(m.groupName) === !!opts.finishing);
    const pool = wanted.length ? wanted : all;
    const statics = pool.filter((m) => / static/.test(m.name));
    const from = statics.length ? statics : pool;
    if (from.length) { const move = from[pick(from.length)]; return { group: move.groupName, move }; }
  }
  return undefined;
}

/** The opening transition for a fighter: `Trans Stand-<style><tactic>`. */
export function openingTransition(db: Ildb, style: string, tactic: Tactic): IlMove | undefined {
  const want = `Trans Stand-${style}${TACTIC_LETTER[tactic]}`;
  return standTransitions(db, style).find((m) => m.name === want);
}
