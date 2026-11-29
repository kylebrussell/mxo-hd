import { describe, expect, it } from 'vitest';
import { BUDGET_SHARE, PROBE_REF, applyHardwarePreset, choosePreset, classifyAdapter, predictMs, type AdapterFacts } from '../src/render/gpu-class';
import { hasSavedSettings } from '../src/platform/device';
import { STORAGE_KEY, SettingsStore } from '../src/render/settings';

const gpu = (vendor: string, architecture = '', description = '', fallback = false): AdapterFacts => ({ vendor, architecture, description, fallback });
const MP = (w: number, h: number) => w * h;
/** A probe score at which `preset` at this size costs exactly `share` of the 60 fps budget. */
const scoreFor = (preset: 'low' | 'medium' | 'high', px: number, share: number) => (predictMs(preset, px, PROBE_REF) * PROBE_REF) / ((1000 / 60) * share);

describe('adapter class', () => {
  it('tells software, integrated and discrete adapters apart', () => {
    expect(classifyAdapter(gpu('google', 'swiftshader', '', true))).toBe('fallback');
    expect(classifyAdapter(gpu('microsoft', '', 'Microsoft Basic Render Driver'))).toBe('fallback');
    expect(classifyAdapter(gpu('intel', 'gen-12lp'))).toBe('integrated');
    expect(classifyAdapter(gpu('intel', 'xe-lpg'))).toBe('integrated');
    expect(classifyAdapter(gpu('intel', 'gen-12hp'))).toBe('discrete'); // Arc (Alchemist)
    expect(classifyAdapter(gpu('intel', '', 'Intel(R) Arc(TM) A770 Graphics'))).toBe('discrete');
    expect(classifyAdapter(gpu('apple', 'metal-3'))).toBe('integrated');
    expect(classifyAdapter(gpu('qualcomm', 'adreno-7xx'))).toBe('integrated');
    expect(classifyAdapter(gpu('nvidia', 'ampere'))).toBe('discrete');
    expect(classifyAdapter(gpu('amd', 'rdna-3'))).toBe('unknown');
    expect(classifyAdapter(gpu('amd', 'rdna-3', 'AMD Radeon(TM) Graphics'))).toBe('integrated');
  });
});

describe('first-run preset', () => {
  const laptop3k = MP(2880, 1800), fhd = MP(1920, 1080);
  it('software adapters get low, without a probe too', () => {
    expect(choosePreset(gpu('google', 'swiftshader', '', true), null, fhd).preset).toBe('low');
    expect(choosePreset(gpu('google', 'swiftshader', '', true), 999, fhd).preset).toBe('low');
  });
  it('without a probe: integrated GPUs start on medium, the rest keep high', () => {
    expect(choosePreset(gpu('intel', 'gen-12lp'), null, laptop3k).preset).toBe('medium');
    expect(choosePreset(gpu('nvidia', 'ampere'), null, laptop3k).preset).toBe('high');
    expect(choosePreset(gpu('amd', 'rdna-2'), null, laptop3k).preset).toBe('high');
  });
  it('the calibration GPU keeps high, even at 4K', () => {
    expect(choosePreset(gpu('nvidia', 'ampere'), PROBE_REF, MP(3840, 2160)).preset).toBe('high');
  });
  it('never picks above high however fast the GPU', () => {
    expect(choosePreset(gpu('nvidia', 'lovelace'), PROBE_REF * 100, MP(7680, 4320)).preset).toBe('high');
  });
  it('steps down as the GPU gets slower', () => {
    const f = gpu('intel', 'xe-lpg');
    const order = ['high', 'medium', 'low'];
    let last = 0;
    for (const s of [PROBE_REF, PROBE_REF / 4, PROBE_REF / 10, PROBE_REF / 20, PROBE_REF / 40, PROBE_REF / 200]) {
      const i = order.indexOf(choosePreset(f, s, laptop3k).preset);
      expect(i).toBeGreaterThanOrEqual(last);
      last = i;
    }
    expect(last).toBe(2); // never below low
  });
  it('picks the best preset that fits the budget share, at the screen size', () => {
    const f = gpu('intel', 'gen-12lp');
    // just fast enough for high at this size -> high; a little slower -> medium
    expect(choosePreset(f, scoreFor('high', laptop3k, BUDGET_SHARE) * 1.01, laptop3k).preset).toBe('high');
    expect(choosePreset(f, scoreFor('high', laptop3k, BUDGET_SHARE) * 0.99, laptop3k).preset).toBe('medium');
    // the same GPU on a smaller screen can afford more
    const s = scoreFor('high', laptop3k, BUDGET_SHARE) * 0.99;
    expect(choosePreset(f, s, MP(1366, 768)).preset).toBe('high');
  });
  it('the resolution caps bound the prediction: medium costs the same at 1080p and above', () => {
    expect(predictMs('medium', MP(3840, 2160), 10)).toBeCloseTo(predictMs('medium', fhd, 10), 9);
    expect(predictMs('high', MP(3840, 2160), 10)).toBeGreaterThan(predictMs('high', fhd, 10));
  });
});

describe('first-run preset store wiring', () => {
  const fhd = MP(1920, 1080);
  it('applies the chosen preset only when asked, and only the first run probes', async () => {
    const mem = new Map<string, string>();
    const ls = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    expect(hasSavedSettings(ls)).toBe(false);
    const store = new SettingsStore(ls);
    // a software adapter never probes, so no device is touched
    const r = await applyHardwarePreset(store, undefined as unknown as GPUDevice, gpu('google', 'swiftshader', '', true), fhd);
    expect(r.preset).toBe('low');
    expect(store.preset).toBe('low');
    expect(hasSavedSettings(ls)).toBe(true);
    expect(new SettingsStore(ls).preset).toBe('low'); // saved like a player's choice
    const keep = new SettingsStore(ls);
    await applyHardwarePreset(keep, undefined as unknown as GPUDevice, gpu('google', 'swiftshader', '', true), fhd, false);
    expect(mem.get(STORAGE_KEY)).toContain('"preset":"low"');
  });
});
