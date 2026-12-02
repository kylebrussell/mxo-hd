/** ?e2e=targetcon: Target.uia con-level name colour (src/ui/uia/targetcon-e2e.ts). */
import type { PlayE2e } from '../registry';
import { targetConE2e } from '../../ui/uia/targetcon-e2e';

const run: PlayE2e = (c) => targetConE2e({ hud: c.hud, log: c.log });
export default run;
