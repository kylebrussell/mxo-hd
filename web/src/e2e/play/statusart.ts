/** ?e2e=statusart: PARITY-GAPS #21 (Status_Base.uia CUIFX art + full-body character render). */
import type { PlayE2e } from '../registry';
import { statusArtE2e } from '../../ui/parity/status-art-e2e';

const run: PlayE2e = (c) => statusArtE2e({ hud: c.hud, log: c.log });
export default run;
