import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import {
  CHAT_COMMANDS_PATH,
  CHAT_DIVIDER_MIN_PANE_H,
  CHAT_MENU_STR,
  chatButtonMenuItems,
  chatCommandInput,
  chatCommandMenuEntries,
  chatMenuFrameHeight,
  chatMenuFrameWidth,
  chatPaneMenuItems,
  communityButtonMenuItems,
  computeMessageDividerLayout,
  computeTextDividerLayout,
  parseChatCommandsXml,
  placeChatMenuAbove,
  placeChatMenuAt,
  placeChatSubmenu,
} from '../src/ui/uia/chat-menu';
import { AssetStore } from '../src/assets';
import { NodeFS } from '../tools/nodefs';
import { loadSta, STA } from '../src/ui/install/sta';

const SAMPLE_XML = `<?xml version="1.0" encoding="utf-8"?>
<CHAT_COMMAND_TABLE>
  <CHAT_MENU_ELEMENT name="Emotes" nameid="0xAA0000DE" cmd="" commandid="0x00000000" autoexecute="0">
    <CHAT_MENU_ELEMENT name="Greeting" nameid="0xAA0000DD" cmd="" commandid="0x00000000" autoexecute="0">
      <CHAT_MENU_ELEMENT name="/wave" nameid="0x3A00000C" cmd="/wave" commandid="0x3A00000C" autoexecute="1"></CHAT_MENU_ELEMENT>
    </CHAT_MENU_ELEMENT>
  </CHAT_MENU_ELEMENT>
  <CHAT_MENU_ELEMENT name="Slash Commands" nameid="0xAA0000E7" cmd="" commandid="0x00000000" autoexecute="0">
    <CHAT_MENU_ELEMENT name="Chat Types" nameid="0xAA0000E8" cmd="" commandid="0x00000000" autoexecute="0">
      <CHAT_MENU_ELEMENT name="/cc (crew chat)" nameid="0x0200012A" cmd="/fc" commandid="0x600000C8" autoexecute="0"></CHAT_MENU_ELEMENT>
      <CHAT_MENU_ELEMENT name="/shout (shout)" nameid="0xAA0000ED" cmd="/shout" commandid="0x2E000006" autoexecute="0"></CHAT_MENU_ELEMENT>
    </CHAT_MENU_ELEMENT>
    <CHAT_MENU_ELEMENT name="Utility" nameid="0x0200002A" cmd="" commandid="0x00000000" autoexecute="0">
      <CHAT_MENU_ELEMENT name="/loc" nameid="0x600000BD" cmd="/loc" commandid="0x600000BD" autoexecute="1"></CHAT_MENU_ELEMENT>
    </CHAT_MENU_ELEMENT>
  </CHAT_MENU_ELEMENT>
</CHAT_COMMAND_TABLE>`;

describe('chat-menu model (client.dll 7.6005 ViewChat / ChCX / ChcX / SMCO)', () => {
  it('builds the 6 Chat_Text_Button_Chat (ChCX, 0x62070450) items and gates Team/Crew/Faction by membership', () => {
    const solo = chatButtonMenuItems({ inTeam: false, inCrew: false, inFaction: false });
    expect(solo.map((i) => [i.action, i.fourcc, i.label, i.enabled])).toEqual([
      ['area', 'ChAT', 'Area Chat', true],
      ['team', 'NoOp', 'Team Chat', false],
      ['crew', 'NoOp', 'Crew Chat', false],
      ['faction', 'NoOp', 'Faction Chat', false],
      ['options', 'CORn', 'Options', true],
      ['afk', 'ChAF', 'AFK', true],
    ]);

    const grouped = chatButtonMenuItems({ inTeam: true, inCrew: true, inFaction: true });
    expect(grouped.every((i) => i.enabled)).toBe(true);
    expect(grouped.slice(0, 4).every((i) => i.fourcc === 'ChAT')).toBe(true);
  });

  it('builds the 3 Chat_Text_Button_Community (ChcX, 0x620707b0) items in exact stock order', () => {
    const items = communityButtonMenuItems();
    expect(items.map((i) => [i.action, i.fourcc, i.label, i.enabled])).toEqual([
      ['buddyList', 'ChBE', 'Buddy List', true],
      ['openCrew', 'TCrw', 'Crew', true],
      ['openFaction', 'TFac', 'Faction', true],
    ]);
  });

  it('builds chat pane context menus for system pane, empty text pane, and remote/ignored player lines', () => {
    expect(chatPaneMenuItems('system', null).map((i) => [i.action, i.fourcc, i.label])).toEqual([
      ['filters', 'ChFO', 'Filters'],
      ['clearSystem', 'ChCS', 'Clear'],
    ]);
    expect(chatPaneMenuItems('text', { sender: 'WebRunner', isSelf: true }).map((i) => i.action)).toEqual([
      'filters', 'clearText',
    ]);
    expect(chatPaneMenuItems('text', { sender: 'WebScout', ignored: false, isSelf: false }).map((i) => [i.action, i.handle])).toEqual([
      ['reply', 'WebScout'],
      ['addBuddy', 'WebScout'],
      ['ignore', 'WebScout'],
      ['filters', undefined],
      ['clearText', undefined],
    ]);
    expect(chatPaneMenuItems('text', { sender: 'WebScout', ignored: true, isSelf: false }).map((i) => i.action)).toEqual([
      'reply', 'addBuddy', 'unignore', 'filters', 'clearText',
    ]);
  });

  it('parses chat_commands.xml hierarchy, prefers stringtable commandid over XML cmd typo, and formats SMAC input', () => {
    const strs = new Map<number, string>([
      [0x600000c8, '/cc'],
      [0x2e000006, '/shout'],
      [0x3a00000c, '/wave'],
      [0x600000bd, '/loc'],
    ]);
    const tree = parseChatCommandsXml(SAMPLE_XML, (id) => strs.get(id));
    const entries = chatCommandMenuEntries(tree);
    expect(entries.map((e) => [e.label, e.fourcc])).toEqual([
      ['Emotes', 'SMPO'],
      ['Slash Commands', 'SMPO'],
    ]);
    const chatTypes = entries[1].children![0];
    expect(chatTypes.label).toBe('Chat Types');
    const cc = chatTypes.children![0];
    expect(cc.command).toBe('/cc');
    expect(cc.autoExecute).toBe(false);
    expect(chatCommandInput(cc)).toEqual({ text: '/cc ', autoExecute: false });

    const wave = entries[0].children![0].children![0];
    expect(wave.command).toBe('/wave');
    expect(wave.autoExecute).toBe(true);
    expect(chatCommandInput(wave)).toEqual({ text: '/wave ', autoExecute: true });
  });

  it('places popups above buttons, at cursor, and submenu flyouts clamped to screen', () => {
    expect(placeChatMenuAbove({ x: 4, y: 346, w: 27, h: 21 }, { w: 140, h: 144 }, { w: 1024, h: 768 })).toEqual({ x: 4, y: 202 });
    expect(placeChatMenuAbove({ x: 950, y: 50, w: 27, h: 21 }, { w: 140, h: 144 }, { w: 1024, h: 768 })).toEqual({ x: 884, y: 0 });
    expect(placeChatMenuAt({ x: 990, y: 750 }, { w: 140, h: 56 }, { w: 1024, h: 768 })).toEqual({ x: 884, y: 712 });
    expect(placeChatSubmenu({ x: 4, y: 200, w: 140, h: 56 }, 210, { w: 150, h: 100 }, { w: 1024, h: 768 })).toEqual({ x: 142, y: 210 });
    // flips left when overflowing right edge
    expect(placeChatSubmenu({ x: 880, y: 200, w: 140, h: 56 }, 210, { w: 150, h: 100 }, { w: 1024, h: 768 })).toEqual({ x: 732, y: 210 });
    expect(chatMenuFrameHeight(6)).toBe(144);
    expect(chatMenuFrameWidth(chatButtonMenuItems({ inTeam: false, inCrew: false, inFaction: false }))).toBeGreaterThanOrEqual(140);
  });

  it('computes Chat_MessageDivider (0x62063190) and Chat_TextDivider (0x62063370) clamps to 34 px min panes', () => {
    // Stock Chat_Text.uia default coordinates
    const main = { x: 1, y: 370, w: 273, h: 229 };
    const sys = { x: 6, y: 395, w: 252, h: 68 };
    const msgDiv = { x: 3, y: 464, w: 269, h: 4 };
    const text = { x: 6, y: 469, w: 252, h: 85 };
    const textDiv = { x: 3, y: 555, w: 269, h: 4 };
    const input = { x: 6, y: 560, w: 247, h: 34 };

    // Drag MessageDivider up 20 px
    const up = computeMessageDividerLayout({ sys, msgDiv, text, textDiv }, 444);
    expect(up.msgDiv.y).toBe(444);
    expect(up.sys.h).toBe(48);
    expect(up.text.y).toBe(449);
    expect(up.text.h).toBe(105);

    // Clamp top & bottom at 34 px
    const topClamp = computeMessageDividerLayout({ sys, msgDiv, text, textDiv }, 350);
    expect(topClamp.sys.h).toBe(CHAT_DIVIDER_MIN_PANE_H);
    const botClamp = computeMessageDividerLayout({ sys, msgDiv, text, textDiv }, 600);
    expect(botClamp.text.h).toBe(CHAT_DIVIDER_MIN_PANE_H);

    // Drag TextDivider up 20 px grows Chat_Text_Input from 34 to 54 px
    const growIn = computeTextDividerLayout({ main, text, textDiv, input }, 535);
    expect(growIn.textDiv.y).toBe(535);
    expect(growIn.text.h).toBe(65);
    expect(growIn.input.y).toBe(540);
    expect(growIn.input.h).toBe(54);

    // Dragging TextDivider past bottom clamps input at 34 px (5 px bottom margin)
    const botIn = computeTextDividerLayout({ main, text, textDiv, input }, 600);
    expect(botIn.input.h).toBe(CHAT_DIVIDER_MIN_PANE_H);
  });

  const installDir = 'C:/Users/russe/Developer/mxo-client/MxO';
  const itWithInstall = existsSync(installDir) ? it : it.skip;

  itWithInstall('loads real 7.6005 resource/misc/chat_commands.xml and resolves stock strings', async () => {
    const store = await AssetStore.open(new NodeFS(installDir));
    const strings = await loadSta(store, STA.client);
    const str = (id: number) => strings.get(id);
    const xml = new TextDecoder().decode(await store.readPath(CHAT_COMMANDS_PATH));
    const entries = chatCommandMenuEntries(parseChatCommandsXml(xml, str));
    expect(entries.map((e) => e.label)).toEqual(['Emotes', 'Slash Commands']);
    const chatTypes = entries[1].children!.find((c) => c.label === 'Chat Types');
    expect(chatTypes?.children?.map((c) => [c.command, c.autoExecute])).toEqual([
      ['/tc', false],
      ['/cc', false],
      ['/fc', false],
      ['/t', false],
      ['/shout', false],
    ]);
    const util = entries[1].children!.find((c) => c.label === 'Utility');
    expect(util?.children?.some((c) => c.command === '/loc' && c.autoExecute)).toBe(true);
    expect(str(CHAT_MENU_STR.areaChat)).toBe('Area Chat');
    expect(str(CHAT_MENU_STR.buddyList)).toBe('Buddy List');
    expect(str(CHAT_MENU_STR.filters)).toBe('Filters');
    expect(str(CHAT_MENU_STR.clear)).toBe('Clear');
  });
});
