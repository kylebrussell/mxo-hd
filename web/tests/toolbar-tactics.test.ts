import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FORCE_COMBAT, FORCE_COMBAT_HEIGHT, FORCE_COMBAT_RANGE, FORCE_COMBAT_SLOT_FLAG,
  FREE_FIRE_DEFAULT_RANGE, FREE_FIRE_HEIGHT, NO_FORCE_COMBAT_ABILITY, NO_FREE_FIRE_SLOT,
  canForceCombat, canFreeFire, forceCombatIcon, freeFireIcon, nextForceCombat,
} from '../src/ui/uia/toolbar-tactics';

describe("the ability bar's Free Fire slot (client.dll 0x62103be0)", () => {
  const bag = new Map([[3, 2565]]);
  const at = (s: number) => bag.get(s);
  it('shows the fist (Toolbar_EmptySlot_REF) with no Free Fire weapon', () => {
    expect(freeFireIcon(undefined, at)).toEqual({ kind: 'fists' });
    expect(freeFireIcon(NO_FREE_FIRE_SLOT, at)).toEqual({ kind: 'fists' });
    expect(freeFireIcon(7, at)).toEqual({ kind: 'fists' }); // the slot is empty now
  });
  it("shows the weapon's own icon when one is chosen", () => {
    expect(freeFireIcon(3, at)).toEqual({ kind: 'item', goid: 2565 });
  });
});

describe("the ability bar's Force Combat slot (client.dll 0x621037a0 / 0x625fac28)", () => {
  const bag = new Map([[3, 2565]]);
  const at = (s: number) => bag.get(s);
  it('defaults to Self Defense (17, 0x11) when unset, zero, or 0x1000', () => {
    expect(forceCombatIcon(undefined, at)).toEqual({ kind: 'ability', id: DEFAULT_FORCE_COMBAT });
    expect(forceCombatIcon(0, at)).toEqual({ kind: 'ability', id: 17 });
    expect(forceCombatIcon(NO_FORCE_COMBAT_ABILITY, at)).toEqual({ kind: 'ability', id: 17 });
  });
  it('resolves chosen combat styles and high-bit inventory slots as 0x625dd550 does', () => {
    expect(forceCombatIcon(133, at)).toEqual({ kind: 'ability', id: 133 });
    expect(forceCombatIcon(1112, at)).toEqual({ kind: 'ability', id: 1112 });
    expect(forceCombatIcon((FORCE_COMBAT_SLOT_FLAG | 3) >>> 0, at)).toEqual({ kind: 'item', goid: 2565 });
    expect(forceCombatIcon((FORCE_COMBAT_SLOT_FLAG | 7) >>> 0, at)).toEqual({ kind: 'ability', id: 17 });
    expect(forceCombatIcon((FORCE_COMBAT_SLOT_FLAG | NO_FREE_FIRE_SLOT) >>> 0, at)).toEqual({ kind: 'ability', id: 17 });
  });
  it('keeps the current selection on 0, 0x1000, or slot 0x6b as 0x625dd5f0 does', () => {
    expect(nextForceCombat(17, 0)).toBe(17);
    expect(nextForceCombat(17, NO_FORCE_COMBAT_ABILITY)).toBe(17);
    expect(nextForceCombat(17, (FORCE_COMBAT_SLOT_FLAG | NO_FREE_FIRE_SLOT) >>> 0)).toBe(17);
    expect(nextForceCombat(17, 1112)).toBe(1112);
    expect(nextForceCombat(1112, (FORCE_COMBAT_SLOT_FLAG | 3) >>> 0)).toBe((FORCE_COMBAT_SLOT_FLAG | 3) >>> 0);
  });
});

describe('tactic slot greyscale usability (UIRenderStyle_GreyScale_RezID 0x60000038)', () => {
  const selfPos = [1000, 500, 2000] as const;
  const npcAt = (dx: number, dy: number, dz: number) => ({
    kind: 'npc' as const,
    pos: [selfPos[0] + dx, selfPos[1] + dy, selfPos[2] + dz] as const,
    isDead: false,
    health: 100,
  });

  it('canForceCombat (0x621a1ff0): requires living non-object target within 600 cm horiz and 200 cm vert, out of interlock', () => {
    expect(canForceCombat({ selfPos, selfDead: false, inFight: false, target: null })).toBe(false);
    expect(canForceCombat({ selfPos: null, selfDead: false, inFight: false, target: npcAt(100, 0, 0) })).toBe(false);
    expect(canForceCombat({ selfPos, selfDead: true, inFight: false, target: npcAt(100, 0, 0) })).toBe(false);
    expect(canForceCombat({ selfPos, selfDead: false, inFight: true, target: npcAt(100, 0, 0) })).toBe(false);
    expect(canForceCombat({ selfPos, selfDead: false, inFight: false, target: { ...npcAt(100, 0, 0), self: true } })).toBe(false);
    expect(canForceCombat({ selfPos, selfDead: false, inFight: false, target: { ...npcAt(100, 0, 0), kind: 'object' } })).toBe(false);
    expect(canForceCombat({ selfPos, selfDead: false, inFight: false, target: { ...npcAt(100, 0, 0), isDead: true } })).toBe(false);
    expect(canForceCombat({ selfPos, selfDead: false, inFight: false, target: { ...npcAt(100, 0, 0), health: 0 } })).toBe(false);

    expect(canForceCombat({ selfPos, selfDead: false, inFight: false, target: npcAt(FORCE_COMBAT_RANGE, FORCE_COMBAT_HEIGHT, 0) })).toBe(true);
    expect(canForceCombat({ selfPos, selfDead: false, inFight: false, target: npcAt(FORCE_COMBAT_RANGE + 1, 0, 0) })).toBe(false);
    expect(canForceCombat({ selfPos, selfDead: false, inFight: false, target: npcAt(100, FORCE_COMBAT_HEIGHT + 1, 0) })).toBe(false);
  });

  it('canFreeFire (0x62103e67 / 0x621a22a0): greyscale when unarmed, else uses Tool/Range * 100 cm and 1200 cm height', () => {
    // bare fists (slot 0x6b -> armed: false) always greyscale even right next to a living NPC
    expect(canFreeFire({ selfPos, selfDead: false, inFight: false, target: npcAt(100, 0, 0), armed: false })).toBe(false);
    expect(canFreeFire({ selfPos, selfDead: false, inFight: false, target: null, armed: true, rangeMetres: 16 })).toBe(false);
    expect(canFreeFire({ selfPos, selfDead: false, inFight: true, target: npcAt(100, 0, 0), armed: true, rangeMetres: 16 })).toBe(false);

    // Revolver (Tool/Range = 16 m -> 1600 cm horizontal, CombatMaxHeight = 1200 cm vertical)
    expect(canFreeFire({ selfPos, selfDead: false, inFight: false, target: npcAt(1200, 0, 0), armed: true, rangeMetres: 16 })).toBe(true);
    expect(canFreeFire({ selfPos, selfDead: false, inFight: false, target: npcAt(1600, FREE_FIRE_HEIGHT, 0), armed: true, rangeMetres: 16 })).toBe(true);
    expect(canFreeFire({ selfPos, selfDead: false, inFight: false, target: npcAt(1601, 0, 0), armed: true, rangeMetres: 16 })).toBe(false);
    expect(canFreeFire({ selfPos, selfDead: false, inFight: false, target: npcAt(1000, FREE_FIRE_HEIGHT + 1, 0), armed: true, rangeMetres: 16 })).toBe(false);

    // Fallback range when Tool/Range is absent or 0
    expect(canFreeFire({ selfPos, selfDead: false, inFight: false, target: npcAt(FREE_FIRE_DEFAULT_RANGE, 0, 0), armed: true })).toBe(true);
    expect(canFreeFire({ selfPos, selfDead: false, inFight: false, target: npcAt(FREE_FIRE_DEFAULT_RANGE + 1, 0, 0), armed: true })).toBe(false);
  });
});
