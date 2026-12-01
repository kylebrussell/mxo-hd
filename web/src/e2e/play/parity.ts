/** [parity] ?e2e=parity (src/ui/parity/e2e.ts). */
import type { PlayE2e } from '../registry';
import { parityE2e } from '../../ui/parity/e2e';

const run: PlayE2e = (c) => parityE2e({ ...c.play.parity(), hud: c.hud, log: c.log });
export default run;
