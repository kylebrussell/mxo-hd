/** [s8social] ?e2e=pvp: /pvp, the flag, /stuck (src/ui/s8social/pvp-e2e.ts). */
import type { PlayE2e } from '../registry';
import { pvpE2e } from '../../ui/s8social/pvp-e2e';

const run: PlayE2e = (c) => pvpE2e({ hud: c.hud, phase: c.play.phase, log: c.log });
export default run;
