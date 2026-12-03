/** ?e2e=chatmenu: stock Chat_Text.uia popup menus (ChCX, ChcX, SMCO, pane context) and draggable splitters. */
import type { PlayE2e } from '../registry';
import { chatMenuE2e } from '../../ui/uia/chatmenu-e2e';

const run: PlayE2e = (c) => chatMenuE2e({ hud: c.hud, log: c.log });
export default run;
