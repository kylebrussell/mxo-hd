import { Reader } from './bin';

/**
 * .metr world file (loose, e.g. resource/worlds/final_world/tutorial_v2/tutorial_v2.metr): one SCIN per sector.
 *   'METR' ... 'SINS' u32 size, u32 count, then count x SCIN:
 *   'SCIN' u32 size (after the 12-byte header), u32 word, u16 len + path (backslashes), u16 sector index,
 *   i16 grid box[6] (thousands), f32 min[3], max[3], size[3],
 *   u32 resource ids: SSR, SID, SIDI, SIDG, NAV, COD, then a property schema we do not need here.
 * (Layout cross-checked with mxo-hd/research/world-data/metr_sectors.py.)
 */
export interface SectorInfo {
  index: number;
  path: string;
  name: string;
  min: [number, number, number];
  max: [number, number, number];
  ssr: number; sid: number; sidi: number; sidg: number; nav: number; cod: number;
}

export function parseMetr(bytes: Uint8Array): SectorInfo[] {
  let p = -1;
  for (let i = 0; i + 4 <= bytes.length; i++) {
    if (bytes[i] === 0x53 && bytes[i + 1] === 0x49 && bytes[i + 2] === 0x4e && bytes[i + 3] === 0x53) { p = i; break; }
  }
  if (p < 0) throw new Error('metr: no SINS');
  const h = new Reader(bytes, p + 8);
  const count = h.u32();
  p += 12;
  const out: SectorInfo[] = [];
  for (let i = 0; i < count; i++) {
    const r = new Reader(bytes, p);
    if (r.tag() !== 'SCIN') throw new Error(`metr: expected SCIN at 0x${p.toString(16)}`);
    const size = r.u32();
    r.u32();
    const end = p + 12 + size;
    const len = r.u16();
    let path = '';
    for (const c of r.bytesAt(len)) path += String.fromCharCode(c);
    const index = r.u16();
    r.skip(12);
    const box = r.f32s(9);
    const [ssr, sid, sidi, sidg, nav, cod] = [r.u32(), r.u32(), r.u32(), r.u32(), r.u32(), r.u32()];
    path = path.replace(/\\/g, '/');
    out.push({
      index, path, name: path.split('/').pop() ?? path,
      min: [box[0], box[1], box[2]], max: [box[3], box[4], box[5]],
      ssr, sid, sidi, sidg, nav, cod,
    });
    p = end;
  }
  return out;
}

/** World files the render proof knows about (paths relative to the MxO folder). */
export const WORLDS: Record<string, string> = {
  tutorial: 'resource/worlds/final_world/tutorial_v2/tutorial_v2.metr',
  slums: 'resource/worlds/final_world/slums_barrens_full.metr',
  downtown: 'resource/worlds/final_world/downtown/dt_world.metr',
  international: 'resource/worlds/final_world/international/it.metr',
  datamine: 'resource/worlds/final_world/constructs/archive/archive_datamine/datamine.metr',
  sati: 'resource/worlds/final_world/constructs/archive/archive_sati/sati.metr',
  loading_area: 'resource/worlds/loading_area/la.metr',
};
