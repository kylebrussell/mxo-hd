/**
 * Generate the optional assets.creation file from the same MXO_INSTALL the host serves.
 * Run with vite-node tools/prebuild-creation.ts. Only publish the generated file on the game host.
 */
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { openStore } from './charlib';
import { CLOTHING_SLOTS, type CatalogLibrary } from '../src/game/appearance';
import { creationSource, LABELS, loadCreationData, readCreationSnapshot, type CreationSnapshot } from '../src/game/creation-data';

const store = await openStore();
const data = await loadCreationData(store);
const { lib, starting, clothing } = data.catalog;
// Preserve item ordinals, including gaps. A body's model and the actual colour materials stay in the install.
const sexData = ({ bodies, items, bitWidths }: CatalogLibrary['male']) => ({
  bodies: bodies.map(({ id, name }) => ({ id, name })), items, bitWidths,
});
const snapshot: CreationSnapshot = {
  version: 1, source: creationSource(store),
  library: {
    male: sexData(lib.male), female: sexData(lib.female),
    categories: lib.categories.map(({ index, name, components }) => ({
      index, name, components: components.map(({ id, body, colors }) => ({ id, body, colors: { length: colors.length } })),
    })),
  },
  starting, clothing: [...clothing.values()], traits: data.traits,
  strings: Object.values(LABELS).flatMap(([id]): [number, string][] => data.strings.has(id) ? [[id, data.strings.get(id)!]] : []),
};
const json = JSON.stringify(snapshot);
const restored = readCreationSnapshot(JSON.parse(json), creationSource(store));
assert.deepEqual(restored.traits, data.traits);
for (const key of Object.keys(LABELS) as (keyof typeof LABELS)[]) assert.equal(restored.label(key), data.label(key));
for (const sex of ['male', 'female'] as const) {
  const opts = data.catalog[sex];
  assert.deepEqual(restored.catalog[sex], opts);
  assert.deepEqual(restored.catalog.defaults(sex), data.catalog.defaults(sex));
  for (const body of opts.bodies) {
    const base = { ...data.catalog.defaults(sex), body: body.value };
    for (const { value: hair } of opts.hairs) {
      assert.equal(restored.catalog.hairColors({ ...base, hair }), data.catalog.hairColors({ ...base, hair }));
    }
    for (const { value: facialDetail } of opts.facial) {
      assert.equal(restored.catalog.facialColors({ ...base, facialDetail }), data.catalog.facialColors({ ...base, facialDetail }));
    }
    for (const slot of CLOTHING_SLOTS) for (const { goid } of opts.clothing[slot].items) {
      const look = { ...base, clothes: { ...base.clothes, [slot]: goid } };
      assert.deepEqual(restored.catalog.rsi(look), data.catalog.rsi(look));
    }
  }
}
const file = '.local/creation-' + createHash('sha256').update(json).digest('hex').slice(0, 16) + '.json';
mkdirSync('.local', { recursive: true });
writeFileSync(file, json);
console.log(file, Buffer.byteLength(json), 'bytes,', clothing.size, 'starter items,', data.traits.length, 'traits');
console.log('Source records', snapshot.source, '— install read took', data.ms, 'ms');
process.exit(0);
