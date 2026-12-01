import { describe, expect, it } from 'vitest';
import { BOOTH_MENU, HL_STR, HardlineSelection, exitPromptText, type HlDistrict } from '../src/ui/parity/hardline-model';

const districts: HlDistrict[] = [
  { logical: 1, name: 'Richland', hardlines: [{ id: 152, name: 'Mara Central', pos: [0, 0, 0] }, { id: 49, name: 'Mara Northwest' }] },
  { logical: 2, name: 'Downtown', hardlines: [{ id: 7, name: 'South Vauxton (Central)' }] },
  { logical: 3, name: 'International', hardlines: [] },
];

describe('the stock hardline windows', () => {
  it('lists the booth menu in the stock order with the client strings', () => {
    expect(BOOTH_MENU.map((m) => m.action)).toEqual(['marketplace', 'loadingArea', 'hardlines', 'upload', 'abilities', 'exit']);
    expect(BOOTH_MENU.map((m) => m.str)).toEqual([0x01000346, 0x01000329, 0x02000042, 0x010002de, 0x010001f5, 0x010002dd]);
  });

  it('words the exit prompt as client.dll does for 80 fb', () => {
    const s = new Map<number, string>([[HL_STR.loadingArea, 'Loading Area'], [HL_STR.reenterLoadingArea, 'Do you wish to re-enter the Loading Area?']]);
    expect(exitPromptText(true, (id) => s.get(id))).toEqual({ title: 'Loading Area', text: 'Do you wish to re-enter the Loading Area?' });
    expect(exitPromptText(false, () => undefined)).toEqual({ title: 'Quit Game', text: 'Do you wish to leave the Matrix?' });
  });

  it('opens the booth city in the tree, folds cities and selects hardlines', () => {
    const m = new HardlineSelection();
    m.set(districts, { logical: 1, hardline: 152 });
    expect(m.rows().map((r) => (r.kind === 'district' ? `${r.open ? '-' : '+'}${r.name}` : `  ${r.name}${r.here ? '*' : ''}`)))
      .toEqual(['-Richland', '  Mara Central*', '  Mara Northwest', '+Downtown', '+International']);
    m.toggle(2);
    expect(m.rows().filter((r) => r.kind === 'hardline').length).toBe(3);
    expect(m.map.logical).toBe(2);
    expect(m.select(2, 999)).toBe(false);
    expect(m.select(2, 7)).toBe(true);
    expect(m.rows().find((r) => r.kind === 'hardline' && r.selected)).toMatchObject({ id: 7 });
  });

  it('Teleport refuses the hardline you stand at and needs a selection', () => {
    const m = new HardlineSelection();
    m.set(districts, { logical: 1, hardline: 152 });
    expect(m.teleport()).toEqual({ ok: false, why: 'none' });
    m.select(1, 152);
    expect(m.teleport()).toEqual({ ok: false, why: 'same' });
    m.select(2, 7);
    expect(m.teleport()).toEqual({ ok: true, from: { logical: 1, hardline: 152 }, to: { logical: 2, hardline: 7 } });
    // The Loading Area has no hardline of its own: any selection goes.
    m.set(districts, null, 2);
    expect(m.open.has(2)).toBe(true);
    m.select(1, 152);
    expect(m.teleport()).toMatchObject({ ok: true, from: null });
  });

  it('pans and zooms the map inside the page', () => {
    const m = new HardlineSelection();
    m.set(districts, null, 1);
    m.pan(-1, 0);
    expect(m.view()).toEqual([0, 0, 1]); // the whole page can't move
    m.zoom(1);
    expect(m.view()).toEqual([0.25, 0.25, 0.5]);
    m.pan(1, 0);
    expect(m.view()[0]).toBeCloseTo(0.25 + (10 / 300) * 0.5, 6);
    for (let i = 0; i < 100; i++) m.pan(1, 1);
    expect(m.view()).toEqual([0.5, 0.5, 0.5]);
    for (let i = 0; i < 5; i++) m.zoom(1);
    expect(m.map.zoom).toBe(8);
    for (let i = 0; i < 5; i++) m.zoom(-1);
    expect(m.view()).toEqual([0, 0, 1]);
  });
});
