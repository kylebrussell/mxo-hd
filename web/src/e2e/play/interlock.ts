/** ?e2e=interlock: the stock close-combat window Interlock.uia, stock cvars and the tactics bar option (src/ui/uia/interlock-e2e.ts). */
import type { PlayE2e } from '../registry';
import { interlockE2e } from '../../ui/uia/interlock-e2e';

const run: PlayE2e = (c) => interlockE2e({ hud: c.hud, log: c.log });
export default run;
