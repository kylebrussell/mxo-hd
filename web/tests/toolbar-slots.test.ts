import { describe, expect, it } from 'vitest';
import { toolbarSlot } from '../src/ui/uia/toolbar-slots';

describe("the ability bar's slots (client.dll viewtoolbar)", () => {
  it('hides an empty slot\'s button (flags &= ~0x13 at 0x621048da): only the strip and the number show', () => {
    expect(toolbarSlot(false)).toEqual({ button: false, iconStatic: false });
  });

  it('shows a slot with an ability (flags |= 0x13 at 0x621043f7), without the static animation', () => {
    expect(toolbarSlot(true)).toEqual({ button: true, iconStatic: false });
  });
});
