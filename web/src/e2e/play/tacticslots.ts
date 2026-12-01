/** ?e2e=tacticslots: the ability bar's Force Combat and Free Fire slots (src/ui/uia/tacticslots-e2e.ts). */
import type { PlayE2e } from '../registry';
import { tacticSlotsE2e } from '../../ui/uia/tacticslots-e2e';

const run: PlayE2e = (c) => tacticSlotsE2e({ hud: c.hud, freeFireSlot: () => c.hud.core.game.freeFireSlot?.(), log: c.log });
export default run;
