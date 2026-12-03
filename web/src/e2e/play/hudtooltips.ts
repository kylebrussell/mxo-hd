/** ?e2e=hudtooltips: stock .uia Tooltip_ID tooltips + ToolBar ability/tactic tooltips (src/ui/uia/hudtooltips-e2e.ts). */
import type { PlayE2e } from '../registry';
import { hudTooltipsE2e } from '../../ui/uia/hudtooltips-e2e';

const run: PlayE2e = (c) => hudTooltipsE2e({ hud: c.hud, log: c.log });
export default run;
