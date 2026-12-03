/**
 * play.html?e2e=loadingsplash: the select -> world load showed the stock Splash.uia loading screen (./loading-splash.ts)
 * as client.dll's splash view (viewsplash.cpp) does, and it is gone once the player has control:
 *  1. It opened full-screen with "Negotiating with Servers..." (0x32000006) at 0.
 *  2. Then "Loading World..." (0x32000005), "Creating RSI" (0x3a0000ac) and "Starting World..." (0x32000007), in that
 *     order, each label the client's own string, and the bar never moved backwards and ended between 95 and 100.
 *  3. It closed before control (hidden now; the HUD is up), and Splash.uia's widgets are the layout's own
 *     (Background_Image, Splash_Progress, Splash_Label).
 */
import type { Hud } from '../index';
import { splashLog, SPLASH_STR, SPLASH_FALLBACK, type SplashStage } from './loading-splash';

export interface LoadingSplashE2eOptions { hud: Hud; log(s: string): void }

export async function loadingSplashE2e(o: LoadingSplashE2eOptions) {
  const { hud, log } = o;
  const out: Record<string, unknown> = {};
  try {
    const el = document.querySelector<HTMLElement>('[data-splash="1"]');
    const str = (s: SplashStage) => hud.data.str(SPLASH_STR[s]) ?? SPLASH_FALLBACK[s];
    const shows = splashLog.filter((e) => e.kind === 'show');
    const prog = splashLog.filter((e) => e.kind === 'progress');
    const stages: SplashStage[] = [];
    for (const e of prog) if (e.stage && stages[stages.length - 1] !== e.stage) stages.push(e.stage);
    const labels = Object.fromEntries(stages.map((s) => [s, prog.find((e) => e.stage === s)?.label ?? '']));
    const positions = prog.map((e) => e.pos ?? 0);
    const monotonic = positions.every((p, i) => i === 0 || p >= positions[i - 1]);
    const first = shows[0];
    out.opened = { count: shows.length, stage: first?.stage, rect: first?.rect, screen: { w: innerWidth, h: innerHeight },
      pass: first?.stage === 'negotiating' && !!first.rect && first.rect.w >= innerWidth - 1 && first.rect.h >= innerHeight - 1 && positions[0] === 0 };
    const want: SplashStage[] = ['negotiating', 'loadingWorld', 'creatingRsi', 'startingWorld'];
    out.stages = { stages, labels, positions: positions.slice(0, 40), last: positions[positions.length - 1],
      pass: want.every((s, i) => stages[i] === s) && want.every((s) => labels[s] === str(s)) && monotonic
        && positions[positions.length - 1] >= 95 && positions[positions.length - 1] <= 100 };
    const names = el ? ['Background_Image', 'Splash_Progress', 'Splash_Label'].map((n) => !!el.querySelector(`[data-name="${n}"]`)) : [];
    out.closed = { hidden: !!el && el.classList.contains('off'), hiddenEvent: splashLog.some((e) => e.kind === 'hide'), widgets: names,
      hudUp: !!document.querySelector('[data-name="Tab_Button_Options"]'),
      pass: !!el && el.classList.contains('off') && splashLog.some((e) => e.kind === 'hide') && names.length === 3 && names.every(Boolean) };
    const parts = [out.opened, out.stages, out.closed] as { pass: boolean }[];
    out.pass = parts.every((p) => p.pass);
  } catch (e) {
    out.pass = false;
    out.error = e instanceof Error ? e.message : String(e);
  }
  log('E2E loadingsplash: ' + JSON.stringify(out));
  return out;
}
