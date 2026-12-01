import { describe, expect, it } from 'vitest';
import { NO_FREE_FIRE_SLOT, freeFireIcon } from '../src/ui/uia/toolbar-tactics';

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
