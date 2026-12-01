/** ?e2e=target: the target window's rank chevrons (src/ui/uia/target-e2e.ts). */
import type { PlayE2e } from '../registry';
import { targetE2e } from '../../ui/uia/target-e2e';

const run: PlayE2e = (c) => targetE2e({ hud: c.hud, log: c.log });
export default run;
