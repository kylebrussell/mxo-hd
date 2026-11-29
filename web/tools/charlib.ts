/** Shared helpers for the read-only character probes: list install resources by extension from rezmap.lta. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NodeFS } from './nodefs';
import { AssetStore } from '../src/assets';

export const ROOT = process.env.MXO_INSTALL ?? 'C:/Users/russe/Developer/mxo-client/MxO';
export async function openStore(): Promise<AssetStore> { return AssetStore.open(new NodeFS(ROOT)); }
let lta: Map<number, string> | undefined;
export function ltaPaths(): Map<number, string> {
  if (!lta) {
    lta = new Map();
    for (const l of readFileSync(join(ROOT, 'rezmap.lta'), 'latin1').split('\n')) {
      const m = /^([0-9A-F]{8}) \S+ "([^"]+)"/.exec(l);
      if (m) lta.set(parseInt(m[1], 16), m[2]);
    }
  }
  return lta;
}
export function listExt(ext: string, filter = ''): [number, string][] {
  const out: [number, string][] = [];
  for (const [rid, p] of ltaPaths()) if (p.toLowerCase().endsWith('.' + ext) && p.toLowerCase().includes(filter)) out.push([rid, p]);
  return out;
}
