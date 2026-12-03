/** ?e2e=statustabs: the Status window's tabs and its Abilities page, Status_Passive.uia (src/ui/uia/statustabs-e2e.ts). */
import type { PlayE2e } from '../registry';
import { statusTabsE2e } from '../../ui/uia/statustabs-e2e';

const run: PlayE2e = (c) => statusTabsE2e({ hud: c.hud, log: c.log });
export default run;
