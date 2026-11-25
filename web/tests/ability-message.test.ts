import { describe, expect, it } from 'vitest';
import { ABILITY_LINE, RANGED_LINE, parseAbilityMessage, rangedContestNotice, rangedOutcome, viralOutcome } from '../src/net/ability-message';
import { pickRangedTarget, retreatPoint } from '../src/ui/items/ranged';

/** mxo-hd AbilityMessages.Build, byte for byte. */
function build(stringId: number, toCaster: boolean, ability: number, abilityObject: number, type: number, caster: string, target: string, values: number[]) {
  const out: number[] = [0x81, 0x67];
  const u16 = (v: number) => out.push(v & 0xff, (v >> 8) & 0xff);
  const u32 = (v: number) => out.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
  const name1At = 0x17, name2At = name1At + 2 + caster.length + 1, valuesAt = name2At + 2 + target.length + 1;
  u16(name1At); u16(name2At); u32(stringId); out.push(toCaster ? 1 : 0); u32(ability); u32(abilityObject); u16(valuesAt);
  out.push(0, type);
  u16(caster.length + 1); for (const c of caster) out.push(c.charCodeAt(0)); out.push(0);
  u16(target.length + 1); for (const c of target) out.push(c.charCodeAt(0)); out.push(0);
  u16(values.length); for (const v of values) u32(v >>> 0);
  return new Uint8Array(out);
}

describe('81 67 ability lines', () => {
  it('reads the viral contest line (FreeCastViralContest.Message)', () => {
    const b = build(ABILITY_LINE.viralDeflect, true, 57, 0, 0x01, 'Itm728053', 'E Pluribus Neo Crusader', [8123, 0, 20511, 0]);
    const m = parseAbilityMessage(b)!;
    expect(m).toMatchObject({ stringId: 0x240000f2, toCaster: true, ability: 57, caster: 'Itm728053', target: 'E Pluribus Neo Crusader', values: [8123, 0, 20511, 0] });
    expect(viralOutcome(b, 57)).toBe('deflect');
    expect(viralOutcome(b, 58)).toBeNull();
    expect(viralOutcome(build(ABILITY_LINE.viralHit, true, 57, 0, 1, 'A', 'B', [3, 0, 1, 0]), 57)).toBe('hit');
  });

  it('other lines and other records are not contest outcomes', () => {
    expect(viralOutcome(build(0x24000001, true, 57, 0, 1, 'A', 'B', []))).toBeNull();
    expect(parseAbilityMessage(new Uint8Array([0x81, 0x68, 0, 0]))).toBeNull();
    const b = build(ABILITY_LINE.viralHit, true, 57, 0, 1, 'A', 'B', [1, 2]);
    expect(parseAbilityMessage(b.subarray(0, b.length - 3))).toBeNull(); // truncated values
  });
});

describe('at-rest ranged contest (mxo-hd PR 1205)', () => {
  it("reads the caster's deflect and hit notices", () => {
    expect(rangedContestNotice('Sati deflected Hindering Shot. (11183 vs 27566)')).toEqual({ outcome: 'deflect', ability: 130, name: 'Hindering Shot', target: 'Sati', attack: 11183, defense: 27566 });
    expect(rangedContestNotice('Deadly Shot hit E Pluribus Neo Crusader. (27566 vs 11183)')).toEqual({ outcome: 'hit', ability: 454, name: 'Deadly Shot', target: 'E Pluribus Neo Crusader', attack: 27566, defense: 11183 });
    expect(rangedContestNotice('Poison Knife hit A. (5 vs 3)')?.ability).toBe(146);
  });

  it('ignores other lines', () => {
    expect(rangedContestNotice('Sati deflected Logic Barrage. (1 vs 2)')).toBeNull();
    expect(rangedContestNotice('Hindering Shot hit Sati.')).toBeNull();
    expect(rangedContestNotice('Ranged contest deflect.')).toBeNull();
  });

  it("reads a player target's 81 67 lines", () => {
    expect(rangedOutcome(build(RANGED_LINE.deflect, false, 130, 0, 1, 'Caster', 'Target', [1, 0, 2, 0]), 130)).toBe('deflect');
    expect(rangedOutcome(build(RANGED_LINE.hit, false, 454, 0, 1, 'Caster', 'Target', [2, 0, 1, 0]), 454)).toBe('hit');
    expect(rangedOutcome(build(RANGED_LINE.hit, false, 454, 0, 1, 'C', 'T', []), 130)).toBeNull();
    expect(rangedOutcome(build(ABILITY_LINE.viralHit, false, 130, 0, 1, 'C', 'T', []))).toBeNull();
  });
});

describe('ranged target choice', () => {
  const me: [number, number, number] = [0, 95, 0];
  const npc = (view: number, x: number, z: number, extra: Partial<{ name: string; dead: boolean; y: number }> = {}) =>
    ({ view, name: extra.name ?? 'Crusader', dead: extra.dead ?? false, pos: [x, extra.y ?? 95, z] as [number, number, number] });

  it('prefers the nearest NPC in the 400–1,300 band over a closer one', () => {
    const t = pickRangedTarget(me, [npc(1, 126, 0), npc(2, 0, 900), npc(3, 600, 0)])!;
    expect(t.npc.view).toBe(3);
    expect(t.inBand).toBe(true);
  });

  it('falls back to the nearest one (to step back from) when the band is empty; skips Agents, the dead and other floors', () => {
    const t = pickRangedTarget(me, [npc(1, 126, 0), npc(2, 50, 0, { name: 'Agent Gray' }), npc(3, 60, 0, { dead: true }), npc(4, 80, 0, { y: 600 })])!;
    expect(t.npc.view).toBe(1);
    expect(t.inBand).toBe(false);
    expect(pickRangedTarget(me, [npc(1, 2000, 0)])).toBeNull();
  });

  it('steps back directly away from the target to the middle of the band', () => {
    const [x, z] = retreatPoint(me, [126, 95, 0], 650, 0);
    expect(x).toBeCloseTo(126 - 650);
    expect(z).toBeCloseTo(0);
    const [x2, z2] = retreatPoint(me, [126, 95, 0], 650, Math.PI / 2);
    expect(Math.hypot(x2 - 126, z2)).toBeCloseTo(650);
  });
});
