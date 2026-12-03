/** ?e2e=combatpicker: stock ToolBar Close Combat & Free Fire style picker (CombatPicker.uia 0x7a000034). */
import type { PlayE2e } from '../registry';
import { combatPickerE2e } from '../../ui/uia/combatpicker-e2e';

const run: PlayE2e = (c) => combatPickerE2e({
  hud: c.hud,
  forceCombat: () => c.hud.core.game.forceCombat?.(),
  freeFireSlot: () => c.hud.core.game.freeFireSlot?.(),
  log: c.log,
});
export default run;
