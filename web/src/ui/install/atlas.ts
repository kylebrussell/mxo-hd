/**
 * District and neighbourhood maps: resource/interface/GUI/XML/atlas.xml (loose in the install). Each ATLAS_PAGE names
 * a 512×512 .txa (ImageID, a rezmap rid), its world bounds (LowerLeft / UpperRight: x then z) and its parent page.
 * Parsed with a regex so it runs without a DOM (tests, workers).
 */
export interface AtlasPage {
  mapId: number; parent: number; header: number; description: number; imageId: number;
  lowerLeft: [number, number]; upperRight: [number, number]; metr: number; threat: number;
}

/** The Mega City root page; districts are its children (Richland 0xAA000001, Westview …02, Downtown …03, International …04). */
export const ATLAS_ROOT = 0xaa000000;

export function parseAtlas(xml: string): AtlasPage[] {
  const out: AtlasPage[] = [];
  const re = /<ATLAS_PAGE\b([^>]*)>/g;
  for (let m; (m = re.exec(xml));) {
    const a = new Map<string, string>();
    for (const [, k, v] of m[1].matchAll(/(\w+)="([^"]*)"/g)) a.set(k, v);
    const num = (k: string) => (a.has(k) ? Number(a.get(k)) >>> 0 : 0);
    const pair = (k: string): [number, number] => { const [x, z] = (a.get(k) ?? '0 0').trim().split(/\s+/).map(Number); return [x, z]; };
    out.push({ mapId: num('MapID'), parent: num('Parent'), header: num('Header'), description: num('Description'), imageId: num('ImageID'),
      lowerLeft: pair('LowerLeft'), upperRight: pair('UpperRight'), metr: Number(a.get('Metr') ?? 0), threat: Number(a.get('Threat') ?? 0) });
  }
  return out;
}

/** World (x, z) to 0..1 page coordinates, north (+z) up. */
export function worldToPage(p: AtlasPage, x: number, z: number): [number, number] {
  const [x0, z0] = p.lowerLeft, [x1, z1] = p.upperRight;
  return [(x - x0) / (x1 - x0), (z1 - z) / (z1 - z0)];
}

export const pageContains = (p: AtlasPage, x: number, z: number) =>
  x >= p.lowerLeft[0] && x <= p.upperRight[0] && z >= p.lowerLeft[1] && z <= p.upperRight[1];
