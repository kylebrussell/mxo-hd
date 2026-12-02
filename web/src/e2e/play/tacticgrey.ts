/** ?e2e=tacticgrey: ToolBar Force Combat & Free Fire greyscale usability (src/ui/uia/tacticgrey-e2e.ts). */
import type { PlayE2e } from '../registry';
import { tacticGreyE2e } from '../../ui/uia/tacticgrey-e2e';

const run: PlayE2e = (c) => tacticGreyE2e({ hud: c.hud, log: c.log });
export default run;
