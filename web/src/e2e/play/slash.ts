/** ?e2e=slash: PARITY-GAPS #26 stock slash commands (/dance1../dance5, /hardline), src/ui/parity/slash-e2e.ts. */
import type { PlayE2e } from '../registry';
import { slashE2e } from '../../ui/parity/slash-e2e';

const run: PlayE2e = (c) => slashE2e({ hud: c.hud, log: c.log });
export default run;
