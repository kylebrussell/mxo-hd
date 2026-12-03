import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { AssetStore } from '../src/assets';
import { NodeFS } from '../tools/nodefs';
import { parseUia, walkUia } from '../src/formats/uia';
import { Tactic } from '../src/net/combat';
import {
  COMBAT_UI_CVAR_DEFAULTS, INTERLOCK_RID, INTERLOCK_TACTIC_BUTTONS, TOOLBAR_HIDDEN_WITH_TACTICS_BAR, activeTacticButton, centreOn,
  interlockAction, interlockHiddenAtSetup, interlockTacticsBarShown, interlockVariantButtons, packTacticBackgrounds,
} from '../src/ui/uia/interlock';

describe('Interlock.uia as client.dll builds it (viewinterlock.cpp, view 0x0e)', () => {
  it('decodes the action handler 0x620baba0', () => {
    expect(interlockAction('ITSp')).toEqual({ kind: 'tactic', tactic: Tactic.Speed, setting: 0 });
    expect(interlockAction('ITPo')).toEqual({ kind: 'tactic', tactic: Tactic.Power, setting: 0 });
    expect(interlockAction('ITGr')).toEqual({ kind: 'tactic', tactic: Tactic.Grab, setting: 0 });
    expect(interlockAction('ITBl')).toEqual({ kind: 'tactic', tactic: Tactic.Block, setting: 0 });
    expect(interlockAction('IESp')).toEqual({ kind: 'tactic', tactic: Tactic.Speed, setting: 1 });
    expect(interlockAction('IPGr')).toEqual({ kind: 'tactic', tactic: Tactic.Grab, setting: 2 });
    expect(interlockAction('IEBl')).toBeUndefined();
    expect(interlockAction('CbWd')).toEqual({ kind: 'withdraw' });
    expect(interlockAction('ISPi')).toEqual({ kind: 'stylePicker' });
    expect(interlockAction('NoOp')).toBeUndefined();
  });

  it('hides the tactic bar and the queue with the stock cvars, and shows the bar with CombatUINoTacticsBar 0', () => {
    expect(COMBAT_UI_CVAR_DEFAULTS).toEqual({ noTacticsBar: true, noWWCode: true });
    const stock = new Set(interlockHiddenAtSetup());
    for (const n of [...INTERLOCK_TACTIC_BUTTONS, 'Interlock_Button_Withdraw', 'Interlock_StyleBG', 'Interlock_Progress_Timer',
      'Interlock_Text_VsCard', 'Interlock_Next_Slot', 'PlayerQueueClamp', 'TargetQueueClamp']) expect(stock.has(n)).toBe(true);
    expect(interlockVariantButtons()).toHaveLength(36);
    const bar = new Set(interlockHiddenAtSetup({ noTacticsBar: false, noWWCode: true }));
    for (const n of interlockTacticsBarShown()) expect(bar.has(n)).toBe(false);
    expect(bar.has('Interlock_Next_Slot')).toBe(true);
    expect(bar.has('Interlock_PassiveBlock_Button')).toBe(true);
  });

  it('packs the tactic backgrounds leftwards from Interlock_StyleBG (0x620b9120)', () => {
    const at = packTacticBackgrounds({ x: 536, y: 57, w: 36, h: 36 }, {});
    expect(at).toEqual({
      Interlock_BlockBG_Button: { x: 500, y: 57 }, Interlock_GrabBG_Button: { x: 464, y: 57 },
      Interlock_PowerBG_Button: { x: 428, y: 57 }, Interlock_SpeedBG_Button: { x: 392, y: 57 },
    });
  });

  it('centres the Active_Tactic_Border on the pending move\'s button (0x620b7a50)', () => {
    expect(activeTacticButton(Tactic.Power, false)).toBe('Interlock_Power_Button');
    expect(activeTacticButton(Tactic.Power, true)).toBe('Interlock_Button_Withdraw');
    expect(activeTacticButton(null, false)).toBeUndefined();
    expect(centreOn({ x: 431, y: 59, w: 32, h: 32 }, { w: 36, h: 36 })).toEqual({ x: 429, y: 57 });
  });

  const installDir = 'C:/Users/russe/Developer/mxo-client/MxO';
  const itWithInstall = existsSync(installDir) ? it : it.skip;
  itWithInstall('names only widgets the install\'s Interlock.uia and ToolBar.uia have, and every button action decodes', async () => {
    const store = await AssetStore.open(new NodeFS(installDir));
    const il = parseUia(await store.read(INTERLOCK_RID));
    const names = new Set([...walkUia(il.roots)].map((w) => w.name));
    for (const n of [...interlockHiddenAtSetup(), ...interlockTacticsBarShown(), 'Interlock_Active_Tactic_Border']) expect(names.has(n), n).toBe(true);
    for (const w of walkUia(il.roots)) if (w.className === 'Button') expect(interlockAction(w.action), w.name).toBeDefined();
    const tb = parseUia(await store.read(0x280000b4));
    const tbNames = new Set([...walkUia(tb.roots)].map((w) => w.name));
    for (const n of TOOLBAR_HIDDEN_WITH_TACTICS_BAR) expect(tbNames.has(n), n).toBe(true);
  }, 60000);

  itWithInstall('7.6005 client.dll registers CombatUINoTacticsBar and CombatUINoWWCode with 1 and the view reads them', () => {
    const dll = readFileSync(installDir + '/client.dll');
    // push 1; push "CombatUINoTacticsBar" (0x62876e40); mov ecx, 0x629e419c (0x627c7ebb)
    expect(dll.includes(Buffer.from('6a0168406e8762b99c419e62', 'hex'))).toBe(true);
    // push 1; push "CombatUINoWWCode" (0x62876e2c); mov ecx, 0x629e4160 (0x627c7e8b)
    expect(dll.includes(Buffer.from('6a01682c6e8762b960419e62', 'hex'))).toBe(true);
    // the constructor tests the values (+0x34): cmp [0x629e4194], ebx (0x620bc27a) and cmp [0x629e41d0], ebx (0x620bc306)
    expect(dll.includes(Buffer.from('391d94419e62', 'hex'))).toBe(true);
    expect(dll.includes(Buffer.from('391dd0419e62', 'hex'))).toBe(true);
  });
});
