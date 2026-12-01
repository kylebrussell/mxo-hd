/**
 * play.html?e2e=map: the map window's labels (src/ui/uia/map-labels.ts). Opens the map with "show coords" on, then
 * requires Map_Label_Coords to read the client's "X: %I  Y: %I  Z: %I" with the player's position / 100 (rounded as
 * client.dll does), and Map_Label_Location to be one name: the neighbourhood the player is in, else the district.
 */
import type { Hud } from '../index';
import { MAP_COORDS_FALLBACK, MAP_COORDS_STRING, mapCoordsLabel, mapLocationLabel } from './map-labels';

export interface MapE2eOptions { hud: Hud; position(): readonly [number, number, number] | null; log(s: string): void }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const text = (name: string) => (document.querySelector(`[data-name="${name}"]`)?.textContent ?? '').trim();

export async function mapE2e(o: MapE2eOptions) {
  const { hud, log } = o, data = hud.core.data;
  hud.toggle('map', true);
  let got = { coords: '', location: '' }, want = { coords: '', location: '' as string | undefined };
  // The player stands still, so the label settles; allow a few redraws.
  for (let i = 0; i < 30; i++) {
    await sleep(200);
    const f = o.position();
    if (!f) continue;
    const page = data.districtAt(f[0], f[2]);
    if (!page) continue;
    want = {
      coords: mapCoordsLabel(f, data.str(MAP_COORDS_STRING) ?? MAP_COORDS_FALLBACK),
      location: mapLocationLabel(data.str(page.header), data.neighbourhoodAt(f[0], f[2], page).map((p) => data.str(p.header))),
    };
    got = { coords: text('Map_Label_Coords'), location: text('Map_Label_Location') };
    if (got.coords === want.coords && got.location === want.location) break;
  }
  const out = {
    got, want,
    coordsPass: /^X: -?\d+ {2}Y: -?\d+ {2}Z: -?\d+$/.test(got.coords) && got.coords === want.coords,
    locationPass: !!got.location && got.location === want.location && !got.location.includes(' · '),
    pass: false,
  };
  out.pass = out.coordsPass && out.locationPass;
  hud.toggle('map', false);
  log(`map e2e: ${JSON.stringify(out)}`);
  return out;
}
