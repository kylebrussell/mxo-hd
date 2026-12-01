/** ?e2e=compile: Compile.uia on the stock 60 / 61 path (src/ui/s8social/compile-e2e.ts). */
import type { PlayE2e } from '../registry';
import { compileE2e } from '../../ui/s8social/compile-e2e';

const run: PlayE2e = async (c) => {
  const social = c.play.social();
  if (!social) throw new Error('the social layer did not mount');
  return compileE2e({ hud: c.hud, social, client: c.play.client(), log: c.log });
};
export default run;
