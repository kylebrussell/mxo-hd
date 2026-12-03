/** ?e2e=chatlines: chat lines drawn as client.dll's line builder, with WebScout in an iframe (src/ui/parity/chat-lines-e2e.ts). */
import type { PlayE2e } from '../registry';
import { chatLinesE2e } from '../../ui/parity/chat-lines-e2e';

const proxyUrl = () => (document.getElementById('url') as HTMLInputElement | null)?.value ?? '';
const run: PlayE2e = (c) => chatLinesE2e({
  hud: c.hud, log: c.log,
  peerUrl: `${location.pathname}?auto&char=WebScout&combat=0&proxy=${encodeURIComponent(proxyUrl())}`,
});
export default run;
