/** ?e2e=slotnumbers: the ability bar's slot numbers (src/ui/uia/slotnumbers-e2e.ts). */
import type { PlayE2e } from '../registry';
import { slotNumbersE2e } from '../../ui/uia/slotnumbers-e2e';

const run: PlayE2e = (c) => slotNumbersE2e({ hud: c.hud, log: c.log });
export default run;
