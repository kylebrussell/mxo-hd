/** ?e2e=worldmenu: 3D world right-click PopupMenu.uia, Target_BG right-click, dead corpse Search (80 c7 ... 05), vendor Buy (80 c8 ... 02), and player Tell prefill. */
import type { PlayE2e } from '../registry';
import { worldMenuE2e } from '../../ui/parity/world-menu-e2e';

const run: PlayE2e = (c) => worldMenuE2e({
  hud: c.hud,
  client: c.play.client(),
  play: c.play,
  log: c.log,
});
export default run;
