/** ?e2e=itemtips: bag slots' stock item tooltip records in MouseText.uia (src/ui/items/itemtips-e2e.ts). */
import type { PlayE2e } from '../registry';
import { itemTipsE2e } from '../../ui/items/itemtips-e2e';

const run: PlayE2e = (c) => itemTipsE2e({ hud: c.hud, log: c.log });
export default run;
