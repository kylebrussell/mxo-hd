/** ?e2e=statusbase: Status_Base.uia Experience cur/next & plain Attributes + tooltips (src/ui/uia/statusbase-e2e.ts). */
import type { PlayE2e } from '../registry';
import { statusBaseE2e } from '../../ui/uia/statusbase-e2e';

const run: PlayE2e = (c) => statusBaseE2e({ hud: c.hud, log: c.log });
export default run;
