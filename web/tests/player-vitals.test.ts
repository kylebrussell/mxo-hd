import { describe, expect, it } from 'vitest';
import { PLAYER_PROGRESS_BAR_TEXT_DEFAULT, VITALS_STRINGS, vitalsText } from '../src/ui/uia/player-vitals';
import { ReadabilityStore, sanitizeReadability } from '../src/ui/readability-prefs';
import { fillParams } from '../src/ui/uia/render';

// the stringtable_client lines these ids hold in the 7.6005 install
const TABLE = new Map<number, string>([[0x010003c5, 'Health'], [0x600000ee, 'HP %I / %I'], [0xb2000058, 'Inner Strength'], [0x600000f0, 'IS %I / %I']]);
const str = (id: number, ...args: (string | number)[]) => { const t = TABLE.get(id); return t === undefined ? undefined : args.length ? fillParams(t, ...args) : t; };
const v = { health: 420, maxHealth: 500, is: 37, isMax: 200 };

describe("the player window's bar numbers (client.dll PlayerProgressBarText)", () => {
  it('are off by default, as the cvar registered at 0x627c8fa0 (default 0)', () => {
    expect(PLAYER_PROGRESS_BAR_TEXT_DEFAULT).toBe(false);
    expect(sanitizeReadability({}).playerBarText).toBe(PLAYER_PROGRESS_BAR_TEXT_DEFAULT);
    expect(sanitizeReadability({ playerBarText: 'yes' } as never).playerBarText).toBe(false);
  });

  it('hide both labels with the option off: no hover rule shows them', () => {
    const t = vitalsText(str, v, false);
    expect(t.healthLabel).toBeNull();
    expect(t.innerStrengthLabel).toBeNull();
  });

  it('show the client strings with the option on', () => {
    const t = vitalsText(str, v, true);
    expect(t.innerStrengthLabel).toBe('IS 37 / 200');
    expect(t.healthLabel).toBe('HP 420 / 500');
    // no maximum yet (before the first health attribute): nothing to show
    expect(vitalsText(str, { ...v, maxHealth: 0, isMax: 0 }, true)).toMatchObject({ healthLabel: null, innerStrengthLabel: null });
  });

  it("give the bars' backgrounds the client's tooltips either way", () => {
    for (const on of [false, true]) {
      const t = vitalsText(str, v, on);
      expect(t.healthTip).toBe('Health\nHP 420 / 500');
      expect(t.innerStrengthTip).toBe('Inner Strength\nIS 37 / 200');
    }
    expect(Object.values(VITALS_STRINGS).every((id) => TABLE.has(id))).toBe(true);
  });

  it('keeps the option across reloads', () => {
    const data = new Map<string, string>();
    const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, s: string) => { data.set(k, s); } };
    new ReadabilityStore(storage).set({ playerBarText: true });
    expect(new ReadabilityStore(storage).prefs.playerBarText).toBe(true);
  });
});
