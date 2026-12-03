/**
 * docs/PERF.md "Hosted load": a sector's nav (outdoor regions and the interiors its .sidi places, in the sector's frame)
 * and its statics (doors, booths, designer objects) as one derived entry. Before control the page needs both for the
 * nearest sectors; built from the install that is a chain of record reads (.nav, .sidi, .sid, .sidgo, then the
 * interiors' prefabs). As an entry (prebuilt by tools/prebuild.ts on a host, else kept in OPFS after the first build)
 * it is one read.
 */
import type { ByteLru } from './byte-lru';
import type { SectorInfo } from '../formats/metr';
import {
  indexPackedNavRegions, NAV_EDGE_F_STRIDE, NAV_POLY_STRIDE, parseNav,
  type NavPolygon, type PackedNavRegions, type RawPackedNavRegions,
} from './nav';
import { loadSectorNav, type SectorNavSource } from './interior-nav';
import { sectorStatics, type StaticObject } from './objects';
import { decodeValue, encodeValue } from '../cache/value-pack';

export interface SectorNavPack {
  regions: NavPolygon[][];
  outdoorRegions: number;
  /** null: the statics couldn't be read (the page falls back to reading them itself). */
  statics: StaticObject[] | null;
}

/** docs/PERF.md frame round 22: decoded nav pack keeping flat typed-array regions (no NavPolygon/NavEdge expansion). */
export interface DecodedSectorNavPack {
  packed: PackedNavRegions;
  outdoorRegions: number;
  statics: StaticObject[] | null;
}

/** v2 (binary regions): bump when parseNav, loadSectorNav or sectorStatics change what they produce. */
export function navPackKey(metr: string, sector: number): string {
  const w = metr.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(-48);
  return `navpack-${w}-${sector}-v2`;
}

/** Builds a sector's pack from its records (no server placement shift: as the page loads nav, docs/WORLDOBJ.md). */
export async function buildSectorNavPack(src: SectorNavSource, s: SectorInfo, inav: Map<number, Promise<NavPolygon[] | null>> | ByteLru<number, Promise<NavPolygon[] | null>>): Promise<SectorNavPack> {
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

/** The regions as flat typed arrays (exact: doubles), so decoding is a loop over numbers, not a JSON parse of objects. */
const POLY = NAV_POLY_STRIDE, EF = NAV_EDGE_F_STRIDE;

function packRegions(regions: NavPolygon[][]): RawPackedNavRegions {
  let P = 0, E = 0;
  for (const r of regions) for (const p of r) { P++; E += p.edges.length; }
  const out: RawPackedNavRegions = { counts: new Int32Array(regions.length), poly: new Float64Array(P * POLY), edgeCounts: new Int32Array(P), edgeInt: new Int32Array(E * 2), edgeF: new Float64Array(E * EF) };
  let pi = 0, ei = 0;
  regions.forEach((r, ri) => {
    out.counts[ri] = r.length;
    for (const p of r) {
      out.poly.set([p.a, p.b, p.c, p.d, p.minX, p.minZ, p.maxX, p.maxZ, p.winding], pi * POLY);
      out.edgeCounts[pi++] = p.edges.length;
      for (const e of p.edges) { out.edgeInt[ei * 2] = e.region; out.edgeInt[ei * 2 + 1] = e.polygon; out.edgeF.set([e.nx, e.nz, e.x, e.z], ei * EF); ei++; }
    }
  });
  return out;
}

function unpackRegions(x: RawPackedNavRegions): NavPolygon[][] {
  const regions: NavPolygon[][] = [];
  let pi = 0, ei = 0;
  for (const n of x.counts) {
    const r: NavPolygon[] = [];
    for (let k = 0; k < n; k++, pi++) {
      const o = pi * POLY, edges = [];
      for (let m = x.edgeCounts[pi]; m > 0; m--, ei++) edges.push({ region: x.edgeInt[ei * 2], polygon: x.edgeInt[ei * 2 + 1], nx: x.edgeF[ei * EF], nz: x.edgeF[ei * EF + 1], x: x.edgeF[ei * EF + 2], z: x.edgeF[ei * EF + 3] });
      r.push({ a: x.poly[o], b: x.poly[o + 1], c: x.poly[o + 2], d: x.poly[o + 3], edges, minX: x.poly[o + 4], minZ: x.poly[o + 5], maxX: x.poly[o + 6], maxZ: x.poly[o + 7], winding: x.poly[o + 8] });
    }
    regions.push(r);
  }
  return regions;
}

export const packSectorNav = (p: SectorNavPack): Uint8Array => encodeValue({ regions: packRegions(p.regions), outdoorRegions: p.outdoorRegions, statics: p.statics });
export function unpackSectorNav(b: Uint8Array): SectorNavPack {
  const v = decodeValue<{ regions: RawPackedNavRegions; outdoorRegions: number; statics: StaticObject[] | null }>(b);
  return { regions: unpackRegions(v.regions), outdoorRegions: v.outdoorRegions, statics: v.statics };
}
export function decodeSectorNavPack(b: Uint8Array): DecodedSectorNavPack {
  const v = decodeValue<{ regions: RawPackedNavRegions; outdoorRegions: number; statics: StaticObject[] | null }>(b);
  return { packed: indexPackedNavRegions(v.regions), outdoorRegions: v.outdoorRegions, statics: v.statics };
}
