/** ?e2e=forcecombat: the ability bar's Force Combat slot icon (src/ui/uia/forcecombat-e2e.ts). */
import type { PlayE2e } from '../registry';
import { forceCombatE2e } from '../../ui/uia/forcecombat-e2e';

const run: PlayE2e = (c) => forceCombatE2e({ hud: c.hud, forceCombat: () => c.hud.core.game.forceCombat?.(), log: c.log });
export default run;
