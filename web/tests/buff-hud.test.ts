import { describe, expect, it } from 'vitest';
import {
  BUFF_HUD_RECT,
  BUFF_ICON_SIZE,
  BUFF_ROW_ICONS,
  BUFF_TIP_STR,
  BUFF_WIPE_COLOR,
  buffDurationSweep,
  formatBuffTooltip,
  statValueUnit,
} from '../src/ui/uia/buff-hud';
import { buffEntries, type BuffRecord } from '../src/ui/combat';

describe('stock BuffsHud geometry & CUIWipe cover sweep (client.dll 0x6205e4d0 / 0x6243a620)', () => {
  it('matches BuffsHud.uia BuffHud_List rect (320x109) and 10 x 32px icon grid', () => {
    expect(BUFF_HUD_RECT).toEqual({ x: 252, y: 81, w: 320, h: 109 });
    expect(BUFF_ICON_SIZE).toBe(32);
    expect(BUFF_ROW_ICONS).toBe(10);
    expect(BUFF_ICON_SIZE * BUFF_ROW_ICONS).toBe(BUFF_HUD_RECT.w);
  });

  it('returns inactive for untimed or missing timers', () => {
    expect(buffDurationSweep(null, 1000).active).toBe(false);
    expect(buffDurationSweep(undefined, 1000).active).toBe(false);
    expect(buffDurationSweep({ until: 5000, seconds: 0 }, 1000).active).toBe(false);
  });

  it('sweeps counter-clockwise in cover mode (mode 1) from clear (360deg) to dark (0deg)', () => {
    const timer = { until: 11000, seconds: 10 }; // started at 1000ms, ends at 11000ms

    // Fresh buff (0% elapsed): completely clear
    const s0 = buffDurationSweep(timer, 1000);
    expect(s0).toMatchObject({ active: true, progress: 0, remaining: 10, clearDeg: 360, background: 'transparent' });

    // 25% elapsed: top-left Q0 (270deg..360deg) darkened counter-clockwise from 12 o'clock
    const s25 = buffDurationSweep(timer, 3500);
    expect(s25.active).toBe(true);
    expect(s25.progress).toBeCloseTo(0.25, 5);
    expect(s25.clearDeg).toBe(270);
    expect(s25.background).toBe(`conic-gradient(from 0deg, transparent 0deg 270deg, ${BUFF_WIPE_COLOR} 270deg 360deg)`);

    // 50% elapsed: left half (180deg..360deg) darkened
    const s50 = buffDurationSweep(timer, 6000);
    expect(s50.clearDeg).toBe(180);
    expect(s50.background).toBe(`conic-gradient(from 0deg, transparent 0deg 180deg, ${BUFF_WIPE_COLOR} 180deg 360deg)`);

    // 75% elapsed: only top-right Q3 (0deg..90deg) clear
    const s75 = buffDurationSweep(timer, 8500);
    expect(s75.clearDeg).toBe(90);
    expect(s75.background).toBe(`conic-gradient(from 0deg, transparent 0deg 90deg, ${BUFF_WIPE_COLOR} 90deg 360deg)`);

    // Expired (100% elapsed): solid dark wipe colour
    const s100 = buffDurationSweep(timer, 11000);
    expect(s100).toMatchObject({ active: true, progress: 1, remaining: 0, clearDeg: 0, background: BUFF_WIPE_COLOR });
  });

  it('tracks duration seconds on buffEntries alongside latest until', () => {
    const recs: BuffRecord[] = [
      { record: 1, ability: 187, kind: 0x15, stat: 112, value: 25, until: 10000, seconds: 10 },
      { record: 2, ability: 187, kind: 0x15, stat: 114, value: 10, until: 30000, seconds: 30 },
    ];
    const [entry] = buffEntries(recs);
    expect(entry.until).toBe(30000);
    expect(entry.seconds).toBe(30);
  });
});

describe('stock BuffsHud tooltip formatting (client.dll 0x621edcb0 / 0x621eb940 / 0x625138e0)', () => {
  it('maps Ability/ValueType to stock units', () => {
    expect(statValueUnit(0)).toBe('');
    expect(statValueUnit(1)).toBe('%');
    expect(statValueUnit(2)).toBe('pts');
    expect(statValueUnit(3)).toBe('m');
    expect(statValueUnit(undefined)).toBe(' Levels');
  });

  it('groups Upgrades and Downgrades with resolved stat names, units, and durations, skipping stat 0', () => {
    const stats: Record<number, { name: string; unit: string }> = {
      877: { name: 'Sneak Movement', unit: '%' },
      115: { name: 'Movement Speed', unit: '%' },
      1009: { name: 'Melee Defense', unit: 'pts' },
    };
    const str = (id: number) => ({
      [BUFF_TIP_STR.upgrades]: '\r\n{c:DDE205}Upgrades:{/c}\r\n',
      [BUFF_TIP_STR.downgrades]: '\r\n{c:DDE205}Downgrades:{/c}\r\n',
    }[id]);

    const tip = formatBuffTooltip({
      name: 'Hyper-Sprint',
      records: [
        { stat: 0, value: 25, seconds: 0 },
        { stat: 877, value: 15, seconds: 0 },
        { stat: 115, value: 15, seconds: 30 },
        { stat: 1009, value: -10, seconds: 30 },
        { stat: 9999, value: 5, seconds: 0 }, // unresolved stat skipped
      ],
      statInfo: (s) => stats[s],
      str,
    });

    expect(tip).toBe([
      'Hyper-Sprint',
      'Upgrades:',
      'Sneak Movement (+15%)',
      'Movement Speed (+15%): 30secs',
      'Downgrades:',
      'Melee Defense (-10pts): 30secs',
    ].join('\n'));
    expect(tip).not.toMatch(/\bstat \d+/);
  });

  it('includes optional MouseOverTextAddition note stripped of colour tags', () => {
    const tip = formatBuffTooltip({
      name: 'Test Buff',
      note: '{c:DDE205}Extra description{/c}',
      records: [],
      statInfo: () => undefined,
    });
    expect(tip).toBe('Test Buff\nExtra description');
  });
});
