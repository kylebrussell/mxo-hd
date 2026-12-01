/** ?e2e=exppips: the player window's experience pips, bar and tooltip (src/ui/uia/exppips-e2e.ts). */
import type { PlayE2e } from '../registry';
import { expPipsE2e } from '../../ui/uia/exppips-e2e';

const run: PlayE2e = (c) => expPipsE2e({ hud: c.hud, log: c.log });
export default run;
