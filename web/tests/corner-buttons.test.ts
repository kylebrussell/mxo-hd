import { describe, expect, it } from 'vitest';
import { CORNER_LAUNCHERS, openLauncher } from '../src/ui/uia/corner-buttons';
import { UIA_CSS } from '../src/ui/uia/render';

describe('PARITY-GAPS #19: the web launchers off the stock corner', () => {
  it('opens a panel through its launcher, and says when there is none', () => {
    let clicked = 0;
    const doc = { querySelector: (s: string) => (s === '.mxo-hotbar-launch' ? { click: () => { clicked++; } } : null) } as unknown as Document;
    expect(openLauncher('.mxo-hotbar-launch', doc)).toBe(true);
    expect(openLauncher('.mxo-readability-launch', doc)).toBe(false);
    expect(clicked).toBe(1);
  });

  it('names the three launchers the stock HUD hides', () => {
    expect([...CORNER_LAUNCHERS]).toEqual(['.mxo-readability-launch', '.mxo-hotbar-launch', '.hud-layout-launch']);
    expect(typeof UIA_CSS).toBe('string');
  });
});
