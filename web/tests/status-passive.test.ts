import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { disciplineOf, statusPassiveGroups, NO_DISCIPLINE, STATUS_PASSIVE_RID, STATUS_PASSIVE_STR } from '../src/ui/uia/status-passive';
import { AssetStore } from '../src/assets';
import { NodeFS } from '../tools/nodefs';
import { parseUia, walkUia } from '../src/formats/uia';
import { loadSta, STA } from '../src/ui/install/sta';
import { Gob, GOB_PACK } from '../src/ui/install/gob';
import { AbilityFields } from '../src/ui/install/gob-fields';

const disc = (id: number) => (0x80000000 | (id << 10)) >>> 0;
const F: Record<number, Record<string, number>> = {
  2: { 'Ability/IsDiscipline': 1, 'Ability/AbilityRank': 0 },
  17: { 'Ability/DisciplineBelongsTo': disc(2), 'Ability/AbilityRank': 1 },
  184: { 'Ability/DisciplineBelongsTo': disc(2), 'Ability/AbilityRank': 2 },
  276: { 'Ability/DisciplineBelongsTo': disc(275), 'Ability/AbilityRank': 1 },
  900: { 'Ability/AbilityClass': 2, 'Ability/DisciplineBelongsTo': disc(2) },
};
const S: Record<number, string> = { [STATUS_PASSIVE_STR.full]: '%s Abilities', [STATUS_PASSIVE_STR.partial]: '%s Abilities Partial', [STATUS_PASSIVE_STR.level]: 'Level: %I' };
const N: Record<number, string> = { 2: 'Awakened', 17: 'Self Defense', 184: 'Hyper-Sprint', 275: 'Programmer', 276: 'Decompile' };
const deps = { fields: (id: number) => F[id], name: (id: number) => N[id] ?? `#${id}`, str: (id: number) => S[id] };

describe('Status_Passive.uia tree (client.dll viewstatuspassive.cpp 0x620fb020)', () => {
  it('lists an ability under its discipline (0x62519560): itself when IsDiscipline, else DisciplineBelongsTo; none for class 1/2/5', () => {
    expect(disciplineOf(2, F[2])).toBe(2);
    expect(disciplineOf(17, F[17])).toBe(2);
    expect(disciplineOf(276, F[276])).toBe(275);
    expect(disciplineOf(900, F[900])).toBe(NO_DISCIPLINE);
    expect(disciplineOf(5, undefined)).toBe(NO_DISCIPLINE);
  });
  it('makes a node per discipline in order of first listing, "Partial" when the discipline is not held, levels except rank 2', () => {
    const g = statusPassiveGroups([{ id: 2, level: 50 }, { id: 276, level: 7 }, { id: 17, level: 1026 }, { id: 184, level: 1 }, { id: 900, level: 1 }], deps);
    expect(g.map((x) => [x.discipline, x.label, x.partial])).toEqual([[2, 'Awakened Abilities', false], [275, 'Programmer Abilities Partial', true]]);
    expect(g[0].rows).toEqual([
      { id: 2, level: 50, name: 'Awakened', levelText: 'Level: 50', rank2: false },
      { id: 17, level: 1026, name: 'Self Defense', levelText: 'Level: 2', rank2: false },
      { id: 184, level: 1, name: 'Hyper-Sprint', levelText: '', rank2: true },
    ]);
    expect(g[1].rows.map((r) => r.id)).toEqual([276]);
  });

  const installDir = 'C:/Users/russe/Developer/mxo-client/MxO';
  const itWithInstall = existsSync(installDir) ? it : it.skip;
  itWithInstall('7.6005: the layout, the strings and the GOB discipline fields', async () => {
    const store = await AssetStore.open(new NodeFS(installDir));
    const uia = parseUia(await store.read(STATUS_PASSIVE_RID));
    const names = new Set([...walkUia(uia.roots)].map((w) => w.name));
    for (const n of ['StatusPassive_MainWnd', 'StatusPassive_AbilityTree', 'Slider']) expect(names.has(n)).toBe(true);
    const strings = await loadSta(store, STA.client);
    expect(strings.get(STATUS_PASSIVE_STR.full)).toBe('%s Abilities');
    expect(strings.get(STATUS_PASSIVE_STR.partial)).toBe('%s Abilities Partial');
    expect(strings.get(STATUS_PASSIVE_STR.level)).toBe('Level: %I');
    const src = await store.fs.open(GOB_PACK);
    const reader = new AbilityFields(src, await Gob.open(src));
    expect(disciplineOf(2, await reader.of(2))).toBe(2);
    expect(disciplineOf(184, await reader.of(184))).toBe(2);
    expect(disciplineOf(276, await reader.of(276))).toBe(275);
  });
});
