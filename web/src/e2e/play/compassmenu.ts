/** ?e2e=compassmenu: stock Compass.uia minimize/restore (CmpH/CmpS) and Character/Operations PopupMenu.uia menus. */
import type { PlayE2e } from '../registry';
import { compassMenuE2e } from '../../ui/uia/compassmenu-e2e';

const run: PlayE2e = (c) => compassMenuE2e({ hud: c.hud, log: c.log });
export default run;
