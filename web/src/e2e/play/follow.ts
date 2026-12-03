/** ?e2e=follow: PARITY-GAPS #36, Follow by the 3D menu and /follow, with CanFollow's refusals (src/ui/parity/follow-e2e.ts). */
import type { PlayE2e } from '../registry';
import { followE2e } from '../../ui/parity/follow-e2e';

const run: PlayE2e = (c) => followE2e({ hud: c.hud, log: c.log, menu: () => c.play.worldMenu?.().menu });
export default run;
