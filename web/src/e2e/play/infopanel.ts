/** ?e2e=infopanel: stock Inventory/Abilities/Vendor right-click PopupMenu.uia and InfoPanel.uia Details window. */
import type { PlayE2e } from '../registry';
import { infoPanelE2e } from '../../ui/items/infopanel-e2e';

const run: PlayE2e = (c) => infoPanelE2e({
  hud: c.hud,
  client: c.play.client(),
  play: c.play,
  log: c.log,
});
export default run;
