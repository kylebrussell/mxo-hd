/** ?e2e=combatpanels: stock HUD lifecycle for combat-actions & combat-log + ToolBar combat clicks (src/ui/uia/combatpanels-e2e.ts). */
import type { PlayE2e } from '../registry';
import { combatPanelsE2e } from '../../ui/uia/combatpanels-e2e';

const run: PlayE2e = (c) => combatPanelsE2e({ hud: c.hud, log: c.log });
export default run;
