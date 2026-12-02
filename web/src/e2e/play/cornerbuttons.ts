/** ?e2e=cornerbuttons: PARITY-GAPS #19, the web's launchers off the stock corner widgets (src/ui/uia/cornerbuttons-e2e.ts). */
import type { PlayE2e } from '../registry';
import { cornerButtonsE2e } from '../../ui/uia/cornerbuttons-e2e';

const run: PlayE2e = (c) => cornerButtonsE2e({ hud: c.hud, log: c.log });
export default run;
