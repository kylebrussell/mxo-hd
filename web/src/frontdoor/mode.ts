/**
 * Production or dev (docs/HOSTING.md "Front door"). Which one is decided at build time: `MXO_WEB_ENV=production npm run
 * build` bakes `production` in (vite.config.ts `define`); every other build, the dev server and the tests are `dev`,
 * exactly as before this module existed.
 *
 * - **production**: the player-facing front door. play.html shows a login card (no prefilled credentials) with sign-up
 *   and password links; the dev panel's proxy box, folder chooser, `?sector` / `?save + DB` buttons, the debug overlay and
 *   fly mode (F) are hidden or off; dev URL parameters (`?e2e`, `?auto`, `?walk`, `?user`, `?assets`, `?hosted`, `?derived`)
 *   are ignored and asset locations come from mxo-config.json (src/frontdoor/config.ts).
 * - **dev**: everything as it was. `?frontdoor=1` (and `?e2e=frontdoor`, `?e2e=firsthour`) previews the production front door on a dev
 *   build, with dev URL parameters still honoured so it runs on a QA pair.
 */

declare const __MXO_WEB_ENV__: string | undefined;

export interface WebMode {
  /** Built with MXO_WEB_ENV=production. */
  production: boolean;
  /** The player-facing front door is shown (production, or `?frontdoor=1` / `?e2e=frontdoor` on a dev build). */
  frontdoor: boolean;
  /** The dev panel's controls (proxy box, folder chooser, ?sector, ?save + DB, prefilled login, debug overlay, fly mode). */
  devControls: boolean;
  /** Dev URL parameters (?e2e, ?auto, ?walk, ?user, ?assets, ?hosted, ?derived) are honoured. */
  devParams: boolean;
}

/** The build's environment: 'production' only for MXO_WEB_ENV=production builds. */
export function buildEnv(): 'production' | 'dev' {
  return typeof __MXO_WEB_ENV__ !== 'undefined' && __MXO_WEB_ENV__ === 'production' ? 'production' : 'dev';
}

export function webMode(params: URLSearchParams, env: 'production' | 'dev' = buildEnv()): WebMode {
  if (env === 'production') return { production: true, frontdoor: true, devControls: false, devParams: false };
  const frontdoor = params.get('frontdoor') === '1' || params.get('e2e') === 'frontdoor' || params.get('e2e') === 'firsthour';
  return { production: false, frontdoor, devControls: !frontdoor, devParams: true };
}

/** The dev parameters a production page ignores (anything that scripts the page or points it at other servers). */
export const DEV_PARAMS = ['e2e', 'auto', 'walk', 'user', 'assets', 'hosted', 'derived'] as const;

/**
 * The page's parameters as play.ts should read them: unchanged in dev; in production without the dev ones, so a crafted
 * link can't script the page or point it at someone else's asset host.
 */
export function effectiveParams(params: URLSearchParams, mode: WebMode): URLSearchParams {
  if (mode.devParams) return params;
  const out = new URLSearchParams(params);
  for (const k of DEV_PARAMS) out.delete(k);
  return out;
}
