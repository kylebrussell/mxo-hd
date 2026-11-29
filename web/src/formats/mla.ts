import { Reader } from './bin';
import { find, parseChunkFile, payload } from './chunk';

/**
 * .mla material library (resource/materials/alt_materials.mla, rid 0x22000077, 4514 materials).
 * Prefab placements in the sector files name their materials with 4-byte tokens such as "~05x";
 * those are the material names here.
 *   MLIB file { MATS node { MATE node per material {
 *     INFO leaf: u32 category, char[4] name
 *     BLOK node { RSDB leaf: 'REND' u32 renderstyle rid, u32 n, n x (char[4] key, u32 value), u32 0
 *                 (keys SPEC, BASE = base texture rid, BUMP); SPRP leaf: 'SURF' u32, 'TYPE' u32, u8 } } } }
 */
export interface Material {
  name: string;
  category: number;
  renderStyle: number;
  base: number;
  bump: number;
  spec: number;
  params: Record<string, number>;
}

export const ALT_MATERIALS_RID = 0x22000077;
/**
 * resource/materials/environment_materials.mla (rid 0x04000000 in the stale rezmap.lta) has no rezmap.ltb record
 * in the 7.6005 install, but its bytes are in interface_interlock_materials.pkb immediately after alt_materials.mla.
 * It is a ~1.3 MB superset; ~1.3% of Slums material tokens (~23c, ~2Mt, ...) exist only there.
 */
export const ENV_MATERIALS_RID = 0x04000000;

export function parseMaterialLibrary(bytes: Uint8Array): Map<string, Material> {
  const out = new Map<string, Material>();
  const mats = find(parseChunkFile(bytes), 'MATS');
  if (!mats) throw new Error('mla: no MATS');
  for (const mate of mats.children) {
    if (mate.tag !== 'MATE') continue;
    const info = find(mate.children, 'INFO');
    const blok = find(mate.children, 'BLOK');
    if (!info || info.size < 8) continue;
    const ir = new Reader(payload(bytes, info));
    const category = ir.u32();
    const name = ir.tag();
    const m: Material = { name, category, renderStyle: 0, base: 0, bump: 0, spec: 0, params: {} };
    const rsdb = blok && find(blok.children, 'RSDB');
    if (rsdb) {
      const r = new Reader(payload(bytes, rsdb));
      if (r.tag() === 'REND') {
        m.renderStyle = r.u32();
        const n = r.u32();
        for (let i = 0; i < n && r.remaining >= 8; i++) {
          const key = r.tag();
          m.params[key] = r.u32();
        }
      }
      m.base = m.params.BASE ?? 0;
      m.bump = m.params.BUMP ?? 0;
      m.spec = m.params.SPEC ?? 0;
    }
    out.set(name, m);
  }
  return out;
}

/** Merge libraries; earlier ones win (environment before alt). */
export function mergeMaterialLibraries(libs: Uint8Array[]): Map<string, Material> {
  const out = new Map<string, Material>();
  for (const lib of libs) for (const [k, v] of parseMaterialLibrary(lib)) if (!out.has(k)) out.set(k, v);
  return out;
}
