import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { stripUiMarkup } from '../src/ui/uia/render';
import { TOOLBAR_TIP_STR, formatAbilityTooltip, formatPrintfG, formatWeaponTooltip } from '../src/ui/uia/toolbar-tooltips';
import { NodeFS } from '../tools/nodefs';
import { AssetStore } from '../src/assets';
import { parseUia, walkUia } from '../src/formats/uia';
import { GameData } from '../src/ui/data';

const MXO_INSTALL = process.env.MXO_INSTALL || 'C:/Users/russe/Developer/mxo-client/MxO';
const hasInstall = existsSync(MXO_INSTALL);

const STOCK_STRINGS = new Map<number, string>([
  [TOOLBAR_TIP_STR.levelCap, 'Level %I/%I'],
  [TOOLBAR_TIP_STR.level, 'Level (%I)'],
  [TOOLBAR_TIP_STR.isCost, '{c:DDE205}IS Cost: {/c}%i'],
  [TOOLBAR_TIP_STR.memCost, '{c:DDE205}Memory Cost: {/c}%I'],
  [TOOLBAR_TIP_STR.reuseTimer, '{c:DDE205}Re-use Timer: {/c}%gsecs'],
  [TOOLBAR_TIP_STR.range, '{c:DDE205}Range: {/c}%Im'],
  [TOOLBAR_TIP_STR.forceCombatInit, 'Initiate Close-Quarters Interlock Combat'],
  [0x8800006b, 'You are using basic hand to hand combat.'],
]);
const mockStr = (id: number) => STOCK_STRINGS.get(id);

describe('stripUiMarkup', () => {
  it('strips colour/bold/italic tags and normalizes CRLF', () => {
    expect(stripUiMarkup('{c:DDE205}IS Cost: {/c}25\r\n{b}Bold{/b} {i}Italic{/i}\r\n')).toBe('IS Cost: 25\nBold Italic');
  });
});

describe('formatPrintfG', () => {
  it('trims trailing fractional zeros like C %g', () => {
    expect(formatPrintfG(5)).toBe('5');
    expect(formatPrintfG(1.5)).toBe('1.5');
    expect(formatPrintfG(13.25)).toBe('13.25');
  });
});

describe('formatAbilityTooltip (client.dll 0x621e9260 + 0x621edcb0)', () => {
  it('formats a capped leveled ability with Level X/Y, IS Cost, Memory Cost', () => {
    const tip = formatAbilityTooltip({
      name: 'Hyper-Speed',
      level: 1,
      fields: {
        'Ability/AbilityLevelCap': 50,
        'Ability/AbilityRank': 1,
        'Ability/AbilityInnerStrengthCost': 40,
        'Ability/InventoryMemCost': 1,
      },
      str: mockStr,
    });
    expect(tip).toBe('Hyper-Speed\nLevel 1/50\nIS Cost: 40\nMemory Cost: 1');
  });

  it('omits level line for single-level rank >= 2 active abilities and includes Re-use Timer', () => {
    const tip = formatAbilityTooltip({
      name: 'Hyper-Sprint',
      level: 1,
      fields: {
        'Ability/AbilityRank': 2,
        'Ability/AbilityInnerStrengthCost': 25,
        'Ability/InventoryMemCost': 1,
        'Ability/RecastTime': 5,
      },
      str: mockStr,
    });
    expect(tip).toBe('Hyper-Sprint\nIS Cost: 25\nMemory Cost: 1\nRe-use Timer: 5secs');
    expect(tip).not.toContain('Level');
  });

  it('formats an uncapped rank < 2 ability with Level (N)', () => {
    const tip = formatAbilityTooltip({
      name: 'Custom Discipline',
      level: 3,
      fields: { 'Ability/AbilityRank': 1 },
      str: mockStr,
    });
    expect(tip).toBe('Custom Discipline\nLevel (3)');
  });

  it('includes Ability/MouseOverTextAddition without dumping raw MoreInfoID placeholders', () => {
    const tip = formatAbilityTooltip({
      name: 'Self Defense',
      fields: {
        'Ability/AbilityRank': 1,
        'Ability/InventoryMemCost': 0,
        'Ability/MouseOverTextAddition': 0x8800006b,
      },
      str: mockStr,
    });
    expect(tip).toBe('Self Defense\nYou are using basic hand to hand combat.');
  });

  it('formats weapon tooltips with Range when present', () => {
    expect(formatWeaponTooltip({ name: 'MP5K', range: 20, str: mockStr })).toBe('MP5K\nRange: 20m');
    expect(formatWeaponTooltip({ name: 'Brass Knuckles', str: mockStr })).toBe('Brass Knuckles');
  });
});

describe.skipIf(!hasInstall)('7.6005 install .uia Tooltip_ID & GOB ability tooltips', () => {
  it('resolves stock .uia helpIds and formats real GOB abilities cleanly', async () => {
    const store = await AssetStore.open(new NodeFS(MXO_INSTALL));
    const data = new GameData(() => store, () => {});
    await data.ready;
    const str = (id: number) => data.str(id);

    const expectHelp = async (rid: number, widget: string, want: string) => {
      const l = parseUia(await store.read(rid));
      const w = [...walkUia(l.roots)].find((x) => x.name === widget);
      expect(w, `${widget} in 0x${rid.toString(16)}`).toBeTruthy();
      expect(w!.helpId).toBeGreaterThan(0);
      expect(stripUiMarkup(str(w!.helpId)!)).toBe(want);
    };

    await expectHelp(0x280000b2, 'Tab_Button_Options', 'Options Panel');
    await expectHelp(0x02000071, 'Compass_Button_Character', 'Character');
    await expectHelp(0x02000071, 'Compass_Button_Mission', 'Operations');
    await expectHelp(0x02000071, 'Compass_PVP_Indicator', "This PvP indicator will warn you when you're in an area where other players can attack you.");
    await expectHelp(0x280000b4, 'ToolBar_StylePickerButton', 'Use this dropdown slot to select your Close Combat style.');
    await expectHelp(0x280000b4, 'ToolBar_FreeFirePickerButton', 'Use this dropdown slot to select your Free Attack style.');
    await expectHelp(0x0200008c, 'Chat_Text_Button_Community', 'Friends');
    await expectHelp(0x0200008c, 'Chat_Text_Button_Chat', 'Chat Options');
    await expectHelp(0x0200008c, 'ChatOptions_SubMenu', 'Emotes and Commands');
    await expectHelp(0x0200008c, 'CUIButton-0', 'Resize Chat Window');
    await expectHelp(0x02000028, 'Map_Button_ZoomIn', 'Zoom in');
    await expectHelp(0x02000028, 'Map_Button_ZoomOut', 'Zoom out');

    const selfDef = await data.ability(17);
    const selfDefTip = formatAbilityTooltip({ name: selfDef.name, fields: await data.abilityFields(17), str });
    expect(selfDefTip).toBe('Self Defense\nYou are using basic hand to hand combat.');

    const sprint = await data.ability(184);
    const sprintTip = formatAbilityTooltip({ name: sprint.name, level: 1, fields: await data.abilityFields(184), str });
    expect(sprintTip).toBe('Hyper-Sprint\nIS Cost: 25\nMemory Cost: 1\nRe-use Timer: 5secs');

    // Boost Health (187) has raw %1z/%2I/S(%3I) in Info/MoreInfoID — stock tooltip must never leak those.
    const boost = await data.ability(187);
    const boostTip = formatAbilityTooltip({ name: boost.name, level: 1, fields: await data.abilityFields(187), str });
    expect(boostTip).toBe('Boost Health\nRe-use Timer: 30secs');
    expect(boostTip).not.toMatch(/%[0-9][A-Za-z]/);
  }, 20_000);
});
