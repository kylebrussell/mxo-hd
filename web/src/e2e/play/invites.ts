/** ?e2e=invites: invitations asked in the stock MessageBox, with WebScout in an iframe (src/ui/parity/invite-boxes-e2e.ts). */
import type { PlayE2e } from '../registry';
import { inviteBoxesE2e } from '../../ui/parity/invite-boxes-e2e';

const proxyUrl = () => (document.getElementById('url') as HTMLInputElement | null)?.value ?? '';
const run: PlayE2e = (c) => inviteBoxesE2e({
  hud: c.hud, log: c.log,
  peerUrl: `${location.pathname}?auto&char=WebScout&combat=0&proxy=${encodeURIComponent(proxyUrl())}`,
});
export default run;
