/** ?e2e=who: the stock /who lines (src/ui/parity/who-e2e.ts). */
import type { PlayE2e } from '../registry';
import { whoE2e } from '../../ui/parity/who-e2e';

const run: PlayE2e = (c) => whoE2e({ hud: c.hud, log: c.log });
export default run;
