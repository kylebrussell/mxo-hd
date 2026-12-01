/** ?e2e=portrait: the player window's portrait (src/ui/uia/portrait-e2e.ts). */
import type { PlayE2e } from '../registry';
import { portraitE2e } from '../../ui/uia/portrait-e2e';

const run: PlayE2e = (c) => portraitE2e({ hud: c.hud, ...c.play.preview, log: c.log });
export default run;
