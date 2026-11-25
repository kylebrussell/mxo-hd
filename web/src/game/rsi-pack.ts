/**
 * A character's rsivalues row packed into the RSIDescription bytes the server spawns it with, as mxo-hd's
 * PacketsUtils.getRSIBytes does (read-only reference): fixed-width bit fields, most significant bit first, 104 bits
 * (13 bytes), padded to the 15-byte attribute. The character-select screen uses it to draw characters it has not seen
 * in the world yet (the dev server's /dev/rsi reads the row from the throwaway database).
 *
 * Row order (hds MyWorldDbAccess.getRsiValues): sex body hat face shirt coat pants shoes gloves glasses hair
 * facialdetail shirtcolor pantscolor coatcolor shoecolor glassescolor haircolor skintone tattoo facialdetailcolor leggins.
 */
export const RSI_KEYS = ['sex', 'body', 'hat', 'face', 'shirt', 'coat', 'pants', 'shoes', 'gloves', 'glasses', 'hair', 'facialdetail',
  'shirtcolor', 'pantscolor', 'coatcolor', 'shoecolor', 'glassescolor', 'haircolor', 'skintone', 'tattoo', 'facialdetailcolor', 'leggins'] as const;
type Key = (typeof RSI_KEYS)[number];

/** [field, bits]; a string is literal bits. */
const COMMON: (readonly [Key, number] | string)[] = [['sex', 1], ['body', 2], ['hat', 6], ['face', 5], '0', ['shirt', 5]];
const MALE: (readonly [Key, number] | string)[] = [['coat', 6], ['pants', 5], ['shoes', 6], ['gloves', 5], ['glasses', 5], ['hair', 5],
  ['facialdetail', 4], ['shirtcolor', 6], ['pantscolor', 5], ['coatcolor', 5], ['shoecolor', 4], ['glassescolor', 4], ['haircolor', 5],
  ['skintone', 5], '00', ['tattoo', 3], ['facialdetailcolor', 3], '000000'];
const FEMALE: (readonly [Key, number] | string)[] = [['coat', 5], ['pants', 5], ['shoes', 5], ['gloves', 6], ['glasses', 5], ['hair', 5],
  ['leggins', 4], ['facialdetail', 4], ['shirtcolor', 6], ['pantscolor', 5], ['coatcolor', 5], ['shoecolor', 4], ['glassescolor', 4],
  ['haircolor', 5], ['skintone', 5], '00', ['tattoo', 3], ['facialdetailcolor', 3], '000'];

/** The 15-byte RSIDescription for a row of 22 values (0 = male). */
export function packRsi(values: readonly number[]): Uint8Array {
  if (values.length < RSI_KEYS.length) throw new Error(`rsi: ${values.length} values, need ${RSI_KEYS.length}`);
  const v = Object.fromEntries(RSI_KEYS.map((k, i) => [k, values[i] | 0])) as Record<Key, number>;
  let bits = '';
  for (const f of [...COMMON, ...(v.sex === 0 ? MALE : FEMALE)]) {
    if (typeof f === 'string') { bits += f; continue; }
    // NumericalUtils.intToBitsString: zero-padded on the left; a value too wide for its field keeps all its bits.
    bits += (v[f[0]] >>> 0).toString(2).padStart(f[1], '0');
  }
  const out = new Uint8Array(15);
  for (let i = 0; i < 13 && i * 8 < bits.length; i++) out[i] = parseInt(bits.slice(i * 8, i * 8 + 8).padEnd(8, '0'), 2);
  return out;
}
