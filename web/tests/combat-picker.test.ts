import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  COMBAT_PICKER_RID,
  FIGHTING_STYLES,
  PICKER_COLS,
  PICKER_ROWS,
  availableFightingStyles,
  bagWeaponSlots,
  buildPickerCells,
  isPickerEntrySelected,
  isWeaponCategory,
  pickerAnchor,
} from '../src/ui/uia/combat-picker';
import { FORCE_COMBAT_SLOT_FLAG } from '../src/ui/uia/toolbar-tactics';
import { NodeFS } from '../tools/nodefs';
import { AssetStore } from '../src/assets';
import { parseUia, walkUia } from '../src/formats/uia';
import { GameData } from '../src/ui/data';

const MXO_INSTALL = process.env.MXO_INSTALL || 'C:/Users/russe/Developer/mxo-client/MxO';
const hasInstall = existsSync(MXO_INSTALL);

const fourcc = (s: string) => (s.charCodeAt(0) | (s.charCodeAt(1) << 8) | (s.charCodeAt(2) << 16) | (s.charCodeAt(3) << 24)) >>> 0;

describe('combat-picker pure helpers (client.dll 0x62077710 / 0x620777f0 / 0x6251ce80)', () => {
  it('recognizes IW* weapon GOCategoryID FourCCs and rejects non-weapons', () => {
    for (const tag of ['IW00', 'IWHg', 'IWRf', 'IWSm', 'IWDH', 'IWDS']) {
      expect(isWeaponCategory(fourcc(tag))).toBe(true);
    }
    for (const tag of ['ITDt', 'ITHt', 'ITOt', 'IP00']) {
      expect(isWeaponCategory(fourcc(tag))).toBe(false);
    }
    expect(isWeaponCategory(undefined)).toBe(false);
  });

  it('returns fighting styles in exact client.dll 0x6251ce80 order with Self Defense always included', () => {
    expect(FIGHTING_STYLES).toEqual([17, 132, 133, 101, 1006, 1112, 1008]);
    expect(availableFightingStyles(new Set())).toEqual([17]);
    expect(availableFightingStyles(new Set([1112, 101, 184]))).toEqual([17, 101, 1112]);
  });

  it('collects only bag weapon slots (0..95) in ascending slot order', () => {
    const inv = new Map([
      [12, { slot: 12, goid: 698 }],
      [0, { slot: 0, goid: 2407 }], // pill (not weapon)
      [4, { slot: 4, goid: 537 }],
      [100, { slot: 100, goid: 537 }], // worn slot >= 0x60 excluded per 0x621dd7ee
    ]);
    const cats: Record<number, number> = { 537: fourcc('IWHg'), 698: fourcc('IWSm'), 2407: fourcc('IP00') };
    expect(bagWeaponSlots(inv, (g) => cats[g])).toEqual([
      { slot: 4, goid: 537 },
      { slot: 12, goid: 698 },
    ]);
  });

  it('places Close Combat styles in column 0, weapons in column 1, and spills extras to advanced', () => {
    const weapons = [0, 1, 2, 3, 4].map((slot) => ({ slot, goid: 537 + slot }));
    const grid = buildPickerCells('closeCombat', [17, 1112], weapons);
    expect(grid.basic).toHaveLength(PICKER_ROWS * PICKER_COLS);
    expect(grid.basic[0]).toEqual({ kind: 'ability', id: 17 });
    expect(grid.basic[2]).toEqual({ kind: 'ability', id: 1112 });
    expect(grid.basic[4]).toBeNull();
    expect(grid.basic[1]).toEqual({ kind: 'weapon', slot: 0, goid: 537 });
    expect(grid.basic[7]).toEqual({ kind: 'weapon', slot: 3, goid: 540 });
    expect(grid.showAdvancedButton).toBe(true);
    expect(grid.advanced).toEqual([{ kind: 'weapon', slot: 4, goid: 541 }]);
  });

  it('places Free Fire weapons sequentially without fighting styles', () => {
    const weapons = [{ slot: 4, goid: 537 }, { slot: 7, goid: 698 }];
    const grid = buildPickerCells('freeFire', [17, 1112], weapons);
    expect(grid.basic[0]).toEqual({ kind: 'weapon', slot: 4, goid: 537 });
    expect(grid.basic[1]).toEqual({ kind: 'weapon', slot: 7, goid: 698 });
    expect(grid.basic[2]).toBeNull();
    expect(grid.showAdvancedButton).toBe(false);
  });

  it('tracks active selection for styles, close-combat weapons, and free-fire weapons', () => {
    expect(isPickerEntrySelected('closeCombat', { kind: 'ability', id: 17 }, 17, 0x6b)).toBe(true);
    expect(isPickerEntrySelected('closeCombat', { kind: 'ability', id: 1112 }, 17, 0x6b)).toBe(false);
    expect(isPickerEntrySelected('closeCombat', { kind: 'weapon', slot: 4, goid: 537 }, (FORCE_COMBAT_SLOT_FLAG | 4) >>> 0, 0x6b)).toBe(true);
    expect(isPickerEntrySelected('freeFire', { kind: 'weapon', slot: 4, goid: 537 }, 17, 4)).toBe(true);
    expect(isPickerEntrySelected('freeFire', { kind: 'weapon', slot: 7, goid: 698 }, 17, 4)).toBe(false);
  });

  it('anchors directly below opener button and clamps to viewport', () => {
    expect(pickerAnchor({ x: 542, y: 43, w: 34, h: 15 }, { w: 68, h: 132 }, { w: 1024, h: 768 })).toEqual({ x: 542, y: 58 });
    expect(pickerAnchor({ x: 990, y: 700, w: 34, h: 15 }, { w: 68, h: 132 }, { w: 1024, h: 768 })).toEqual({ x: 956, y: 636 });
  });
});

describe.skipIf(!hasInstall)('7.6005 install CombatPicker.uia (0x7a000034) & GOB weapon categories', () => {
  it('parses stock CombatPicker.uia widgets and classifies real GOB weapons vs non-weapons', async () => {
    const store = await AssetStore.open(new NodeFS(MXO_INSTALL));
    const layout = parseUia(await store.read(COMBAT_PICKER_RID));
    const names = new Set([...walkUia(layout.roots)].map((w) => w.name));
    for (const want of [
      'CombatPicker_Background',
      'CombatPicker_Basic_Picker',
      'CombatPicker_AdvanceDropDownButton',
      'CombatPicker_Advanced_Background',
      'CombatPicker_Advanced_Picker',
    ]) {
      expect(names.has(want), `widget ${want}`).toBe(true);
    }

    const data = new GameData(() => store, () => {});
    await data.ready;
    expect(isWeaponCategory((await data.item(537)).category)).toBe(true);   // Revolver1 (IWHg)
    expect(isWeaponCategory((await data.item(698)).category)).toBe(true);   // Submachinegun1 (IWSm)
    expect(isWeaponCategory((await data.item(692)).category)).toBe(true);   // AutomaticRifle1 (IWRf)
    expect(isWeaponCategory((await data.item(2407)).category)).toBe(false); // MaxHealthBoostPill
    expect(isWeaponCategory((await data.item(465)).category)).toBe(false);  // AnalyzeWeaknessTool (ITOt)
  }, 20_000);
});
