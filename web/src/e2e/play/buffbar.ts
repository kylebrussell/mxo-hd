/** ?e2e=buffbar: stock BuffsHud.uia 32x32 buff bar, CUIWipe cover sweep, and stock tooltips (src/ui/uia/buffbar-e2e.ts). */
import type { PlayE2e } from '../registry';
import { buffBarE2e } from '../../ui/uia/buffbar-e2e';

const run: PlayE2e = (c) => buffBarE2e({ hud: c.hud, log: c.log, combat: c.play.combatUi() });
export default run;
