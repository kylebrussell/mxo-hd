/**
 * Read-only probe for Stage 8 social: the client's emote and slash-command strings in stringtable_client.
 * Prints only; writes nothing.  npx vite-node tools/probe-social.ts [mode] [args]
 *   emotes            strings of the server's emote ids
 *   grep <regex>      every string matching
 *   range <hexid> <n> n strings from id
 */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseSta, STA } from '../src/ui/install/sta';

const root = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
const store = await AssetStore.open(new NodeFS(root));
const strings = parseSta(await store.read(STA.client));
const [mode = 'emotes', a, b] = process.argv.slice(2);
const hex = (n: number) => '0x' + (n >>> 0).toString(16).padStart(8, '0');
if (mode === 'grep') {
  const re = new RegExp(a, 'i');
  for (const [id, s] of strings) if (re.test(s)) console.log(hex(id), JSON.stringify(s.slice(0, 160)));
} else if (mode === 'range') {
  const start = parseInt(a, 16);
  for (let i = 0; i < Number(b ?? 64); i++) { const s = strings.get(start + i); if (s !== undefined) console.log(hex(start + i), JSON.stringify(s.slice(0, 160))); }
} else if (mode === 'emotes') {
  const ids = [0x580002e6, 0x5800019b, 0x580002e7, 0x3a00000d, 0x3a000010, 0x3a000011, 0x58000d57, 0x58000d59, 0x3a000016, 0x04000510];
  for (const id of ids) console.log(hex(id), JSON.stringify(strings.get(id)));
}

if (mode === 'vendors') {
  // The server's vendor stock table (mxo-hd data/vendor_items.csv, read-only): which client statics they are.
  const { readFileSync } = await import('node:fs');
  const { parseMetr, WORLDS } = await import('../src/formats/metr');
  const { sectorStatics, ObjectCatalog } = await import('../src/world/objects');
  const { Gob, GOB_PACK } = await import('../src/ui/install/gob');
  const csv = readFileSync(process.env.MXO_HD_DATA ?? 'C:/Users/russe/Developer/mxo-web/.local/src-93bd36ca4/data/vendor_items.csv', 'utf8').split('\n').slice(1).filter(Boolean).map((l) => l.split(';'));
  const wanted = new Map<number, string[]>();
  for (const c of csv) if (c[0] === (process.env.METR ?? '1')) wanted.set(Number(c[1]) >>> 0, c);
  const sectors = parseMetr(await store.readPath(WORLDS[process.env.WORLD ?? 'slums']));
  const bySector = new Map<number, number[]>();
  for (const id of wanted.keys()) { const s = id >>> 20; if (!bySector.has(s)) bySector.set(s, []); bySector.get(s)!.push(id); }
  const gob = await Gob.open(await store.fs.open(GOB_PACK));
  for (const [s, ids] of bySector) {
    const info = sectors.find((x) => x.index === s);
    if (!info) { console.log('sector', s, 'not in slums metr for', ids.map((i) => i.toString(16))); continue; }
    const rd = async (rid: number) => (rid && store.has(rid) ? store.read(rid) : null);
    const list = sectorStatics(info, await rd((info as any).sid), await rd((info as any).sidi));
    for (const id of ids) {
      const o = list.find((x) => x.mxoId === id);
      const r = o ? await gob.record(o.goid) : null;
      console.log(id.toString(16), 'sector', s, o ? `goid ${o.goid} ${r?.name ?? ''} at ${o.pos.map((v) => v.toFixed(0)).join(',')} (server ${wanted.get(id)![3]};${wanted.get(id)![5]})` : 'no static');
    }
  }
  void ObjectCatalog;
}

if (mode === 'gob') {
  const { Gob, GOB_PACK } = await import('../src/ui/install/gob');
  const gob = await Gob.open(await store.fs.open(GOB_PACK));
  for (const id of process.argv.slice(3).map(Number)) { const r = await gob.record(id); console.log(id, r?.name, r?.infoId?.toString(16), r?.infoId ? strings.get(r.infoId) : '', 'price', r?.price, 'complexity', r?.complexity); }
}

if (mode === 'uia') {
  // Widget trees of the layouts lane C binds: name, class, rect, text.
  const { parseUia } = await import('../src/formats/uia');
  for (const ridHex of process.argv.slice(3)) {
    const l = parseUia(await store.read(parseInt(ridHex, 16)));
    console.log(`== ${ridHex} ${l.width}x${l.height}, ${l.widgets.length} widgets`);
    const walk = (w: any, d: number) => {
      const t = w.textId && w.textId !== 0x01000003 ? strings.get(w.textId) : '';
      console.log(`${'  '.repeat(d)}${w.name} [${w.className}] ${w.x},${w.y} ${w.w}x${w.h}${w.action && w.action !== 'NoOp' ? ' ' + w.action : ''}${t ? ' "' + t.slice(0, 40).replace(/\n/g, ' ') + '"' : ''}`);
      for (const c of w.children) walk(c, d + 1);
    };
    for (const r of l.roots) walk(r, 0);
  }
}

if (mode === 'cookbook') {
  const { parseCookbook, COOKBOOK_PATH } = await import('../src/formats/cookbook');
  const t = performance.now();
  const bytes = await store.readPath(COOKBOOK_PATH);
  const book = parseCookbook(bytes);
  console.log(`${COOKBOOK_PATH}: ${bytes.length} bytes, ${book.size} distinct results in ${(performance.now() - t).toFixed(0)} ms`);
  for (const id of (a ? [a, b] : ['2399', '7458']).filter(Boolean).map(Number)) console.log(id, book.get(id));
}

if (mode === 'emoteclips') {
  // How many emote rows resolve to a clip via Monolith.ltp (emotes.pyc) + 0x3a0002fe ILDB + animations.tbl.
  const { parseAnimTable } = await import('../src/formats/animtbl');
  const { parseIldb } = await import('../src/formats/ilb');
  const { MONOLITH_LTP_PATH, parsePycEmoteActions, readLtpEntry } = await import('../src/formats/ltp');
  const { INTERACTIVE_EMOTES_ILDB, buildPairedEmoteClips, emoteClipCoverage, resolveEmoteClip } = await import('../src/ui/s8social/emotes');
  const t = parseAnimTable(await store.read(0x2400002d));
  const names = new Map([...t.ids.keys()].map((n) => [n.toLowerCase(), n]));
  const pyc = await readLtpEntry(await store.readPath(MONOLITH_LTP_PATH), 'emotes.pyc');
  const actions = pyc ? parsePycEmoteActions(pyc) : [];
  const paired = buildPairedEmoteClips(parseIldb(await store.read(INTERACTIVE_EMOTES_ILDB)), t.names);
  const table = { names, actions, paired };
  const c = emoteClipCoverage((id) => strings.get(id), table);
  let actHit = 0;
  for (let i = 1; i < actions.length; i++) if (resolveEmoteClip(i, table)) actHit++;
  console.log(`${c.hit} of ${c.total} emote rows resolve (${actHit}/${actions.length - 1} actions, ${paired.size} paired ILDB entries); missing: ${c.missing.join(' ') || '(none)'}`);
  process.exit(0);
}
