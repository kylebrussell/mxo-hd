/** ?e2e=targetclear: the target window with nothing targeted (src/ui/uia/targetclear-e2e.ts). */
import type { PlayE2e } from '../registry';
import { targetClearE2e } from '../../ui/uia/targetclear-e2e';

const run: PlayE2e = (c) => targetClearE2e({ hud: c.hud, log: c.log });
export default run;
