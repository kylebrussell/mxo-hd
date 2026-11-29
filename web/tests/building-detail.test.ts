import { describe, expect, it } from 'vitest';
import { BUILDING_DETAIL, defaultSettings, deserialize, serialize, snapDetail, worldQuality } from '../src/render/settings';

describe('building detail distance (settings.buildingDetail, docs/PERF.md)', () => {
  it('snaps any value to one of the steps', () => {
    expect(BUILDING_DETAIL).toEqual([1, 1.4, 1.75, 2]);
    expect(snapDetail(1.5, 1)).toBe(1.4);
    expect(snapDetail(1.9, 1)).toBe(2);
    expect(snapDetail(7, 1)).toBe(2);
    expect(snapDetail('x', 1.4)).toBe(1.4);
  });
  it('scales only the far exterior tier', () => {
    const s = { ...defaultSettings('medium'), drawDistance: 2 };
    const off = worldQuality({ ...s, buildingDetail: 1 }), on = worldQuality({ ...s, buildingDetail: 1.4 });
    expect(on.far).toBe(Math.round(off.far * 1.4));
    expect(on.near).toBe(off.near);
    expect(on.slod).toBe(off.slod);
  });
  it('defaults by preset and survives a save', () => {
    expect(defaultSettings('remastered').buildingDetail).toBe(1.4);
    expect(defaultSettings('medium').buildingDetail).toBe(1);
    const s = { ...defaultSettings('remastered'), buildingDetail: 2 };
    expect(deserialize(serialize(s)).settings.buildingDetail).toBe(2);
  });
  it('reads the older on/off mid band', () => {
    const saved = JSON.parse(serialize(defaultSettings('remastered')));
    delete saved.settings.buildingDetail;
    saved.settings.midBand = true;
    expect(deserialize(JSON.stringify(saved)).settings.buildingDetail).toBe(1.75);
    saved.settings.midBand = false;
    expect(deserialize(JSON.stringify(saved)).settings.buildingDetail).toBe(1);
  });
});
