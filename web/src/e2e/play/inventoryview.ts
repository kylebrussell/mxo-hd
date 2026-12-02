/** ?e2e=inventoryview: Inventory.uia bag-tab colours, Info %U, ShortName, and Pin (src/ui/items/inventoryview-e2e.ts). */
import type { PlayE2e } from '../registry';
import { inventoryViewE2e } from '../../ui/items/inventoryview-e2e';

const run: PlayE2e = (c) => inventoryViewE2e({ hud: c.hud, log: c.log });
export default run;
