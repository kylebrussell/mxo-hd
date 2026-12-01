/** ?e2e=map: the map window's location and coordinate labels (src/ui/uia/map-e2e.ts). */
import type { PlayE2e } from '../registry';
import { mapE2e } from '../../ui/uia/map-e2e';

const run: PlayE2e = (c) => mapE2e({ hud: c.hud, position: () => c.hud.core.game.position() ?? null, log: c.log });
export default run;
