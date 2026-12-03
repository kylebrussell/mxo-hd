/** ?e2e=chatcap[&chatcapn=N]: the chat's ChatScrollBackLines limit (src/ui/uia/chatcap-e2e.ts). */
import type { PlayE2e } from '../registry';
import { chatCapE2e } from '../../ui/uia/chatcap-e2e';

const run: PlayE2e = (c) => chatCapE2e({ hud: c.hud, log: c.log, n: Number(new URLSearchParams(location.search).get('chatcapn')) || undefined });
export default run;
