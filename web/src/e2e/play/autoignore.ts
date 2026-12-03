/** ?e2e=autoignore: the stock /autoignore with WebScout in an iframe (src/ui/parity/autoignore-e2e.ts). */
import type { PlayE2e } from '../registry';
import { autoIgnoreE2e } from '../../ui/parity/autoignore-e2e';

const proxyUrl = () => (document.getElementById('url') as HTMLInputElement | null)?.value ?? '';
const run: PlayE2e = (c) => autoIgnoreE2e({
  hud: c.hud, log: c.log,
  peerUrl: `${location.pathname}?auto&char=WebScout&combat=0&proxy=${encodeURIComponent(proxyUrl())}`,
});
export default run;
