/** ?e2e=ticket: PARITY-GAPS #27, a mission ticket double-clicked in the bag sends 59 <slot> (src/ui/items/ticket-e2e.ts). */
import type { PlayE2e } from '../registry';
import { ticketE2e } from '../../ui/items/ticket-e2e';

const run: PlayE2e = (c) => ticketE2e({ hud: c.hud, client: c.play.client(), log: c.log });
export default run;
