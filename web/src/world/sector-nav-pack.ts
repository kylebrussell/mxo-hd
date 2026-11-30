/**
 * docs/PERF.md "Hosted load": a sector's nav (outdoor regions and the interiors its .sidi places, in the sector's frame)
 * and its statics (doors, booths, designer objects) as one derived entry. Before control the page needs both for the
 * nearest sectors; built from the install that is a chain of record reads (.nav, .sidi, .sid, .sidgo, then the
 * interiors' prefabs). As an entry (prebuilt by tools/prebuild.ts on a host, else kept in OPFS after the first build)
 * it is one read.
 */
import type { SectorInfo } from '../formats/metr';
import { parseNav, type NavPolygon } from './nav';
import { loadSectorNav, type SectorNavSource } from './interior-nav';
import { sectorStatics, type StaticObject } from './objects';
import { decodeValue, encodeValue } from '../cache/value-pack';

export interface SectorNavPack {
  regions: NavPolygon[][];
  outdoorRegions: number;
  /** null: the statics couldn't be read (the page falls back to reading them itself). */
  statics: StaticObject[] | null;
}

/** v1: bump when parseNav, loadSectorNav or sectorStatics change what they produce. */
export function navPackKey(metr: string, sector: number): string {
  const w = metr.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(-48);
  return `navpack-${w}-${sector}-v1`;
}

/** Builds a sector's pack from its records (no server placement shift: as the page loads nav, docs/WORLDOBJ.md). */
export async function buildSectorNavPack(src: SectorNavSource, s: SectorInfo, inav: Map<number, Promise<NavPolygon[] | null>>): Promise<SectorNavPack> {
  const read = async (rid: number) => (rid && src.has(rid) ? src.read(rid) : null);
  const [navB, sidB, sidiB, sidgB] = [read(s.nav), read(s.sid), read(s.sidi), read(s.sidg)];
  for (const p of [sidB, sidiB, sidgB]) p.catch(() => {});
  const nb = await navB;
  if (!nb) throw new Error(`sector ${s.index}: no .nav`);
  const l = await loadSectorNav(src, s, parseNav(nb).regions, inav, { serverShift: false });
  let statics: StaticObject[] | null = null;
  try {
    const sidg = await sidgB.catch(() => null);
    try { statics = sectorStatics(s, await sidB, await sidiB, sidg); } catch (e) {
      if (!sidg) throw e;
      statics = sectorStatics(s, await sidB, await sidiB); // a bad .sidgo costs only its designer statics
    }
  } catch { statics = null; }
  return { regions: l.regions, outdoorRegions: l.outdoorRegions, statics };
}

export const packSectorNav = (p: SectorNavPack): Uint8Array => encodeValue(p);
export const unpackSectorNav = (b: Uint8Array): SectorNavPack => decodeValue<SectorNavPack>(b);
