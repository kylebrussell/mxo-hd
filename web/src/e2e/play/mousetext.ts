/** ?e2e=mousetext: the stock cursor tooltip MouseText.uia (src/ui/uia/mousetext-e2e.ts). */
import type { PlayE2e } from '../registry';
import { mouseTextE2e } from '../../ui/uia/mousetext-e2e';

const run: PlayE2e = (c) => mouseTextE2e({ hud: c.hud, log: c.log });
export default run;
