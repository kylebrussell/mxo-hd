/** ?e2e=castingbar: stock Casting.uia smooth bar, colours, hold/fade, and 80 ad interrupt (src/ui/uia/castingbar-e2e.ts). */
import type { PlayE2e } from '../registry';
import { castingBarE2e } from '../../ui/uia/castingbar-e2e';

const run: PlayE2e = (c) => castingBarE2e({ hud: c.hud, log: c.log });
export default run;
