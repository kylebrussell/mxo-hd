/** ?e2e=conditions: the player's and target's condition icons (src/ui/uia/conditions-e2e.ts). */
import type { PlayE2e } from '../registry';
import { conditionsE2e } from '../../ui/uia/conditions-e2e';

const run: PlayE2e = (c) => conditionsE2e({ hud: c.hud, log: c.log, combat: c.play.combatUi() });
export default run;
