/** ?e2e=pda: the level-up advice in the stock PDA message box (src/ui/parity/pda-e2e.ts). */
import type { PlayE2e } from '../registry';
import { pdaE2e } from '../../ui/parity/pda-e2e';

const run: PlayE2e = (c) => pdaE2e({ hud: c.hud, parity: c.play.parityState, log: c.log });
export default run;
