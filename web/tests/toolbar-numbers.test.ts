import { describe, expect, it } from 'vitest';
import { toolbarNumberRect } from '../src/ui/uia/toolbar-numbers';

describe("the ability bar's slot numbers (client.dll viewtoolbar 0x621064b0)", () => {
  it('cuts 17x8 pieces 18 apart from x 249, the digits at y 80 and the Ctl row at y 50', () => {
    expect(toolbarNumberRect(0, 0)).toEqual({ x: 249, y: 80, w: 17, h: 8 });
    expect(toolbarNumberRect(0, 9)).toEqual({ x: 411, y: 80, w: 17, h: 8 });
    expect(toolbarNumberRect(1, 0)).toEqual({ x: 249, y: 50, w: 17, h: 8 });
    expect(toolbarNumberRect(1, 9).x).toBeLessThan(0x1ad); // the loop's bound
  });
});
