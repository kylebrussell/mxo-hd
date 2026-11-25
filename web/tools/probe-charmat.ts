/** Read-only: character material tokens -> render styles -> stage roles, vs the name-based traits. Prints only. */
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';
import { parseMaterialLibrary } from '../src/formats/mla';
import { parseRsa, activeStages } from '../src/formats/rsa';
import { materialTraits } from '../src/character/material';
const store = await AssetStore.open(new NodeFS(process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO'));
const lib = parseMaterialLibrary(await store.read(0x24000143));
console.log('materials', lib.size);
for (const [tok, m] of lib) {
  let line = `${tok} rs ${m.renderStyle.toString(16)} keys ${Object.keys(m.params).join(',')}`;
  try {
    const rs = parseRsa(await store.read(m.renderStyle));
    const st = rs.passes.map((p) => activeStages(p).map((s) => `${s.source}/op${s.colorOp}/uv${s.uvSource}`).join(' ')).join(' | ');
    line += ` -> ${rs.blend} cull ${rs.cull} at ${rs.alphaTest} dl ${rs.dynamicLight} sh ${rs.shaders} inputs ${rs.inputs.map((i) => i.key + ':' + i.mapTo + ':' + i.index).join(',')} stages ${st}`;
  } catch (e) { line += ' rsa ERR ' + (e as Error).message; }
  line += ` name-traits ${JSON.stringify(materialTraits(tok)).replace(/"/g, '')}`;
  console.log(line);
}
