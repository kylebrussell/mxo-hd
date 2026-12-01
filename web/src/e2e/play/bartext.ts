/** ?e2e=bartext: the player window's bar numbers (PlayerProgressBarText) (src/ui/uia/bartext-e2e.ts). */
import type { PlayE2e } from '../registry';
import { barTextE2e } from '../../ui/uia/bartext-e2e';

const run: PlayE2e = (c) => barTextE2e({ hud: c.hud, log: c.log });
export default run;
