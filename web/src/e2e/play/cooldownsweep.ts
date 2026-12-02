/** ?e2e=cooldownsweep: ToolBar.uia CUIWipe radial cooldown sweep (src/ui/uia/cooldownsweep-e2e.ts). */
import type { PlayE2e } from '../registry';
import { cooldownSweepE2e } from '../../ui/uia/cooldownsweep-e2e';

const run: PlayE2e = (c) => cooldownSweepE2e({ hud: c.hud, log: c.log, combat: c.play.combatUi() });
export default run;
