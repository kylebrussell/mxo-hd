/** ?e2e=loadingsplash: the stock Splash.uia loading screen during the select -> world load (src/ui/uia/loadingsplash-e2e.ts). */
import type { PlayE2e } from '../registry';
import { loadingSplashE2e } from '../../ui/uia/loadingsplash-e2e';

const run: PlayE2e = (c) => loadingSplashE2e({ hud: c.hud, log: c.log });
export default run;
