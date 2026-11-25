/**
 * Read-only probe for the original client's key-binding vocabulary: prints the stringtable_client texts of the
 * ID_CONFIG_KEYS_*, ID_KEY_* and ID_MCI_HOTKEY_* strings (names from mxo-research's id map, texts from the install),
 * and the text of KeyBindOptions*.uia widgets. Writes nothing.
 *   npx vite-node tools/probe-keys.ts [filter regex]
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseSta, STA } from '../src/ui/install/sta';
import { parseUia } from '../src/formats/uia';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const idMap = process.env.MXO_STA_IDS ?? 'C:/Users/russe/Developer/mxo-research/client-data/dumps/strings_tsv/stringtable_client.tsv';
const filter = new RegExp(process.argv[2] ?? '^ID_(CONFIG_KEYS|KEY|MCI_HOTKEY)_');
const store = await AssetStore.open(new NodeFS(root));
const strings = parseSta(await store.read(STA.client));
const ids = new Map<string, number>();
for (const line of readFileSync(idMap, 'utf8').split(/\r?\n/)) { const [n, v] = line.split('\t'); if (n && v) ids.set(n, Number(v) >>> 0); }
for (const [n, id] of ids) if (filter.test(n)) console.log(n.padEnd(52), JSON.stringify(strings.get(id) ?? null));
const lta = readFileSync(join(root, 'rezmap.lta'), 'latin1');
for (const m of lta.matchAll(/^([0-9A-F]{8}) [0-9A-F]{8} "([^"]*(KeyBind|Options)[^"]*\.uia)"/gim)) {
  const rid = parseInt(m[1], 16);
  if (!store.has(rid)) { console.log(m[2], 'not in rezmap'); continue; }
  const l = parseUia(await store.read(rid));
  console.log('\n' + m[2]);
  const walk = (w: any, d: number) => {
    const t = w.textId ? strings.get(w.textId >>> 0) : undefined;
    const tip = w.helpId ? strings.get(w.helpId >>> 0) : undefined;
    if (/KeyBind|Key|Scheme/i.test(w.name) || t) console.log('  '.repeat(d) + w.name, t ? JSON.stringify(t) : '', tip ? 'tip ' + JSON.stringify(tip) : '');
    for (const c of w.children ?? []) walk(c, d + 1);
  };
  for (const r of l.roots) walk(r, 1);
}
