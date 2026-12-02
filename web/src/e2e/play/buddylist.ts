/** ?e2e=buddylist: the stock Buddy List tree, menu and lines, with WebScout in an iframe (src/ui/parity/buddy-list-e2e.ts). */
import type { PlayE2e } from '../registry';
import { buddyListE2e } from '../../ui/parity/buddy-list-e2e';

const proxyUrl = () => (document.getElementById('url') as HTMLInputElement | null)?.value ?? '';
const run: PlayE2e = (c) => buddyListE2e({
  hud: c.hud, log: c.log,
  peerUrl: `${location.pathname}?auto&char=WebScout&combat=0&proxy=${encodeURIComponent(proxyUrl())}`,
});
export default run;
