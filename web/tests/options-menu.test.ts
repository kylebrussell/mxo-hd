import { describe, expect, it } from 'vitest';
import {
  OPTIONS_MENU_ITEMS,
  OPTIONS_MENU_LAYOUT,
  formatOptionsMenuLabel,
  optionsMenuFrameHeight,
  optionsMenuItems,
  placeOptionsMenu,
} from '../src/ui/parity/options-menu';
import { GameSession } from '../src/game/session';
import { JACKOUT_CANCELLED_STRING, isJackoutCancelled } from '../src/net/session';

describe('PARITY-GAPS #18: Options tab popup menu (client.dll 0x620fec00 / 0x620fee9e)', () => {
  it('lists the six stock items in exact client.dll 0x620fec00 order with matching string ids and FourCCs', () => {
    expect(OPTIONS_MENU_LAYOUT).toEqual({ key: 'optionsMenu', rid: 0x020000a1, file: 'PopupMenu', root: 'Popup_Frame' });
    expect(OPTIONS_MENU_ITEMS.map((i) => [i.action, i.fourcc, i.str])).toEqual([
      ['options', 'TOtS', 0x88000052],
      ['worldEvents', 'TOFT', 0x0200014c],
      ['radio', 'RdSh', 0x4400000a],
      ['support', 'TOtT', 0x020000a0],
      ['help', 'TOtH', 0x2800003c],
      ['jackout', 'TOtJ', 0xc6001a5a],
    ]);
  });

  it('omits Radio when DisableMediaPlayer ([0x629e757c]) is set and toggles Support/Jackout availability', () => {
    const def = optionsMenuItems();
    expect(def.map((i) => i.action)).toEqual(['options', 'worldEvents', 'radio', 'support', 'help', 'jackout']);
    expect(def.filter((i) => i.enabled).map((i) => i.action)).toEqual(['options', 'support', 'jackout']);

    const noRadio = optionsMenuItems({ disableMediaPlayer: true });
    expect(noRadio.map((i) => i.action)).toEqual(['options', 'worldEvents', 'support', 'help', 'jackout']);

    const limited = optionsMenuItems({ canSupport: false, canJackout: false });
    expect(limited.filter((i) => i.enabled).map((i) => i.action)).toEqual(['options']);
  });

  it('expands %OPMCI in Options (%OPMCI) via keybind substitution (0x622666e0)', () => {
    expect(formatOptionsMenuLabel('Options (%OPMCI)')).toBe('Options (O)');
    expect(formatOptionsMenuLabel('Options (%opmci)', 'F10')).toBe('Options (F10)');
    expect(formatOptionsMenuLabel('Jackout')).toBe('Jackout');
  });

  it('places Popup_Frame directly above and right-aligned with Tab_Button_Options (0x620fee08..2d)', () => {
    // At 1024x768: Tab_Parent (991,741 33x27) -> Tab_Button_Options (994,744 27x21)
    const btn = { x: 994, y: 744, w: 27, h: 21 };
    const pop = { w: 140, h: optionsMenuFrameHeight(6) };
    expect(pop.h).toBe(144);
    expect(placeOptionsMenu(btn, pop, { w: 1024, h: 768 })).toEqual({ x: 881, y: 600 });
    // Clamps to screen bounds on tiny screens
    expect(placeOptionsMenu({ x: 10, y: 20, w: 27, h: 21 }, pop, { w: 200, h: 200 })).toEqual({ x: 0, y: 0 });
  });

  it('cancels jackingOut back to world when the server sends JackoutCancelledStringId (0x2e000025)', () => {
    const rec = new Uint8Array(36);
    rec[0] = 0x2e;
    rec[1] = 0x07;
    new DataView(rec.buffer).setUint32(13, JACKOUT_CANCELLED_STRING, true);
    expect(isJackoutCancelled(rec)).toBe(true);

    const phases: string[] = [];
    const s = new GameSession({
      send: () => {}, log: () => {}, unloadWorld: () => {}, loadWorld: async () => {}, leaveWorld: () => {},
      phaseChanged: (p) => phases.push(p),
    });
    s.entered();
    expect(s.jackOut()).toBe(true);
    expect(s.phase).toBe('jackingOut');
    s.onRpc(rec);
    expect(s.phase).toBe('world');
    expect(s.jackout).toBeNull();
    expect(phases).toEqual(['world', 'jackingOut', 'world']);
  });
});
