import { describe, expect, it } from 'vitest';
import { CHEVRONS, chevronsShown } from '../src/ui/uia/target-rank';

describe('target window rank chevrons (client.dll 0x62101110)', () => {
  it('shows three for a boss (NPCRank 1), two for tough (2), one for a weakling (3)', () => {
    expect(chevronsShown(1)).toEqual([true, true, true]);
    expect(chevronsShown(2)).toEqual([true, true, false]);
    expect(chevronsShown(3)).toEqual([true, false, false]);
  });

  it('shows none for any other rank (players, unknown)', () => {
    for (const r of [0, 4, 255, null, undefined]) expect(chevronsShown(r)).toEqual([false, false, false]);
  });

  it('keeps the layout order: weakling, tough, boss', () => {
    expect(CHEVRONS).toEqual(['chevron01_weakling', 'chevron02_tough', 'chevron03_boss']);
  });
});
