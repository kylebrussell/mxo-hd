/** ?e2e=listcolors: the Buddy List's stock name colours (src/ui/uia/listcolors-e2e.ts). */
import type { PlayE2e } from '../registry';
import { listColorsE2e } from '../../ui/uia/listcolors-e2e';

const run: PlayE2e = (c) => listColorsE2e({ hud: c.hud, log: c.log });
export default run;
