import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FORCE_COMBAT, FORCE_COMBAT_SLOT_FLAG, NO_FORCE_COMBAT_ABILITY, NO_FREE_FIRE_SLOT,
  forceCombatIcon, freeFireIcon, nextForceCombat,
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
