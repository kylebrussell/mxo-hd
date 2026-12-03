import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import {
  COMPASS_MENU_STR,
  characterMenuItems,
  compassMenuFrameHeight,
  compassMenuFrameWidth,
  formatCompassMenuLabel,
  operationsMenuItems,
  placeCompassMenu,
} from '../src/ui/uia/compass-menu';
import { sanitizePrefs } from '../src/ui/prefs';
import { AssetStore } from '../src/assets';
import { NodeFS } from '../tools/nodefs';
import { parseUia, walkUia } from '../src/formats/uia';
import { loadSta, STA } from '../src/ui/install/sta';

describe('compass-menu model (client.dll 7.6005 CmpH/CmpS/CmpC/CmpM)', () => {
  it('expands bound %*MCI tokens and strips unbound parenthesised tokens cleanly', () => {
    expect(formatCompassMenuLabel('Inventory (%IPMCI)')).toBe('Inventory (I)');
    expect(formatCompassMenuLabel('Upgrade (%UPMCI)')).toBe('Upgrade');
    expect(formatCompassMenuLabel('Actions (%APMCI)')).toBe('Actions (K)');
    expect(formatCompassMenuLabel('Status (%SPMCI)')).toBe('Status (U)');
    expect(formatCompassMenuLabel('Mission (%MPMCI)')).toBe('Mission (J)');
    expect(formatCompassMenuLabel('Map (%MAPMCI)')).toBe('Map (M)');
    expect(formatCompassMenuLabel('Atlas (%ATLMCI)')).toBe('Atlas');
    expect(formatCompassMenuLabel('Team (%TPMCI)')).toBe('Team (P)');
    expect(formatCompassMenuLabel('Simulacra (%SIMMCI)', { SIMMCI: 'L' })).toBe('Simulacra (L)');
  });

  it('builds Character (CmpC, 0x6207ed00) menu in stock order and gates Simulacra on active pet', () => {
    const base = characterMenuItems({ hasSimulacra: false });
    expect(base.map((i) => [i.action, i.fourcc, i.label, i.enabled])).toEqual([
      ['inventory', 'TInv', 'Inventory (I)', true],
      ['upgrade', 'TUgr', 'Upgrade', true],
      ['abilities', 'TAbl', 'Actions (K)', true],
      ['character', 'TSta', 'Status (U)', true],
      ['background', 'TBac', 'Background', true],
    ]);

    const withSim = characterMenuItems({ hasSimulacra: true });
    expect(withSim.length).toBe(6);
    expect(withSim[5]).toMatchObject({ action: 'simulacra', fourcc: 'TSim', label: 'Simulacra', enabled: true });
  });

  it('builds Operations (CmpM, 0x6207eae0) menu in exact stock order with Atlas disabled', () => {
    const ops = operationsMenuItems();
    expect(ops.map((i) => [i.action, i.fourcc, i.label, i.enabled])).toEqual([
      ['missions', 'TMsn', 'Mission (J)', true],
      ['map', 'TMap', 'Map (M)', true],
      ['atlas', 'TAts', 'Atlas', false],
      ['mail', 'TEml', 'Email', true],
      ['team', 'Team', 'Team (P)', true],
    ]);
    expect(ops[2].tip).toBeTruthy();
  });

  it('places Character right-aligned (0x6207f0a9) and Operations left-aligned (0x6207ecaa) above their frames', () => {
    const charFrame = { x: 273, y: 562, w: 71, h: 38 };
    const msnFrame = { x: 456, y: 562, w: 71, h: 38 };
    const popup = { w: 140, h: 122 };
    const screen = { w: 1024, h: 768 };

    // Right-aligned: 273 + 71 - 140 = 204; above: 562 - 122 = 440
    expect(placeCompassMenu('character', charFrame, popup, screen)).toEqual({ x: 204, y: 440 });
    // Left-aligned: 456; above: 562 - 122 = 440
    expect(placeCompassMenu('operations', msnFrame, popup, screen)).toEqual({ x: 456, y: 440 });

    // Clamped inside screen edges
    expect(placeCompassMenu('character', { x: 10, y: 50, w: 40, h: 20 }, popup, screen)).toEqual({ x: 0, y: 0 });
    expect(placeCompassMenu('operations', { x: 960, y: 50, w: 40, h: 20 }, popup, screen)).toEqual({ x: 884, y: 0 });

    expect(compassMenuFrameHeight(5)).toBe(122);
    expect(compassMenuFrameWidth(characterMenuItems())).toBeGreaterThanOrEqual(140);
  });

  it('sanitizes compassMinimized preference cleanly (default false)', () => {
    expect(sanitizePrefs({}).compassMinimized).toBe(false);
    expect(sanitizePrefs({ compassMinimized: true }).compassMinimized).toBe(true);
    expect(sanitizePrefs({ compassMinimized: 'yes' }).compassMinimized).toBe(false);
  });

  const installDir = 'C:/Users/russe/Developer/mxo-client/MxO';
  const itWithInstall = existsSync(installDir) ? it : it.skip;

  itWithInstall('verifies real 7.6005 Compass.uia (0x02000071) roots, buttons, actions, and menu strings', async () => {
    const store = await AssetStore.open(new NodeFS(installDir));
    const uia = parseUia(await store.read(0x02000071));
    const byName = new Map([...walkUia(uia.roots)].map((w) => [w.name, w]));
    expect(byName.get('Compass_ButtonHide')?.action).toBe('CmpH');
    expect(byName.get('Compass_ButtonShow')?.action).toBe('CmpS');
    expect(byName.get('Compass_Button_Character')?.action).toBe('CmpC');
    expect(byName.get('Compass_Button_Character_Small')?.action).toBe('CmpC');
    expect(byName.get('Compass_Button_Mission')?.action).toBe('CmpM');
    expect(byName.get('Compass_Button_Mission_Small')?.action).toBe('CmpM');

    const strings = await loadSta(store, STA.client);
    const str = (id: number) => strings.get(id);
    expect(characterMenuItems({ hasSimulacra: true }, str).map((i) => i.label)).toEqual([
      'Inventory (I)', 'Upgrade', 'Actions (K)', 'Status (U)', 'Background', 'Simulacra',
    ]);
    expect(operationsMenuItems({}, str).map((i) => i.label)).toEqual([
      'Mission (J)', 'Map (M)', 'Atlas', 'Email', 'Team (P)',
    ]);
    for (const id of Object.values(COMPASS_MENU_STR)) expect(str(id)).toBeTruthy();
  });
});
