/** ?e2e=skiptutorial: the chat window's Skip Tutorial button (81 02), its question and 80 a6 (src/ui/uia/skiptutorial-e2e.ts). */
import type { PlayE2e } from '../registry';
import { skipTutorialE2e } from '../../ui/uia/skiptutorial-e2e';

const run: PlayE2e = (c) => skipTutorialE2e({ ...c.play.skipTutorial(), hud: c.hud, log: c.log });
export default run;
