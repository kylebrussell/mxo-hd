/**
 * Ability effects on the cast path: the server shows an ability's execution FX (and the level-up FX) by setting a
 * character's `EffectID` and bumping its `EffectCounter` (AbilityPackets.QueuePlayerAbilityEffect: own view
 * attributes 32/33, other players' and NPCs' EffectID / EffectCounter). Each new counter plays that effect once on
 * the character, through the combat FX renderer (src/render/fx.ts via mountCombat's `fx`).
 *
 *   const fx = new EffectWatcher((entity, effect) => combat.fx.play(effect, { anchor: () => posOf(entity) }));
 *   fx.observe(entity, effectId, counter);   // from any view update or creation
 */
export class EffectWatcher {
  private counters = new Map<number, number>();
  readonly played: { entity: number; effect: number; counter: number; at: number }[] = [];
  constructor(private play: (entity: number, effect: number) => boolean | void) {}

  /** A creation seeds the counter (no FX); a later different counter with a non-zero effect plays it. */
  observe(entity: number, effect: number | undefined, counter: number | undefined, created = false): boolean {
    if (counter === undefined) return false;
    const last = this.counters.get(entity);
    this.counters.set(entity, counter);
    if (created || last === undefined || last === counter || !effect) return false;
    this.played.push({ entity, effect, counter, at: performance.now() });
    if (this.played.length > 200) this.played.shift();
    this.play(entity, effect);
    return true;
  }
  forget(entity: number) { this.counters.delete(entity); }
}
