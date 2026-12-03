/** ?e2e=chatinput: PARITY-GAPS #22, the chat input's live channel words and "Tell %s>" prompt, with WebScout in an iframe (src/ui/parity/chat-input-e2e.ts). */
import type { PlayE2e } from '../registry';
import { chatInputE2e } from '../../ui/parity/chat-input-e2e';

const proxyUrl = () => (document.getElementById('url') as HTMLInputElement | null)?.value ?? '';
const run: PlayE2e = (c) => chatInputE2e({
  hud: c.hud, log: c.log,
  peerUrl: `${location.pathname}?auto&char=WebScout&combat=0&proxy=${encodeURIComponent(proxyUrl())}`,
});
export default run;
