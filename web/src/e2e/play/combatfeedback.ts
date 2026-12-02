/** ?e2e=combatfeedback: stock 81 67 ability messages, 80 ba refusals, 80 e6 XP, and 80 e7 corpse-loot Info lines (src/ui/combatfeedback-e2e.ts). */
import type { PlayE2e } from '../registry';
import { combatFeedbackE2e } from '../../ui/combatfeedback-e2e';

const run: PlayE2e = (c) => combatFeedbackE2e({ hud: c.hud, log: c.log });
export default run;
