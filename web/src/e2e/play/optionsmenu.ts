/** ?e2e=optionsmenu: PARITY-GAPS #18, the Options tab's stock popup menu (src/ui/parity/options-menu-e2e.ts). */
import type { PlayE2e } from '../registry';
import { optionsMenuE2e } from '../../ui/parity/options-menu-e2e';

const run: PlayE2e = (c) => {
  const sk = c.play.skipTutorial();
  return optionsMenuE2e({
    hud: c.hud,
    client: c.play.client(),
    parity: c.play.parityState,
    phase: c.play.phase,
    nudge: sk.nudge,
    log: c.log,
  });
};
export default run;
