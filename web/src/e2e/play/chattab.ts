/** ?e2e=chattab: PARITY-GAPS #29, Tab completes a command word in the chat input (src/ui/parity/chat-tab-e2e.ts). */
import type { PlayE2e } from '../registry';
import { chatTabE2e } from '../../ui/parity/chat-tab-e2e';

const run: PlayE2e = (c) => chatTabE2e({ hud: c.hud, log: c.log });
export default run;
