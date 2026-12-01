/** ?e2e=emptyslots: the ability bar's empty slots (src/ui/uia/emptyslots-e2e.ts). */
import type { PlayE2e } from '../registry';
import { emptySlotsE2e } from '../../ui/uia/emptyslots-e2e';

const run: PlayE2e = (c) => emptySlotsE2e({ hud: c.hud, log: c.log });
export default run;
