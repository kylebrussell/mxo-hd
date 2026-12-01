/**
 * play.html?e2e=skiptutorial: the chat window's Skip Tutorial button (../../net/mission.ts SKIP_TUTORIAL) against the
 * disposable server. The character dies (?die) and reconstructs into the Loading Area, picks the tutorial there (81 00,
 * what the stock picker sends; the web has no picker row for it), and moves until the script's first panel reveal
 * (81 02 0e 00 01, after the camera and movement goals). Then:
 *   - before that 81 02, Skip is hidden; after it, Skip shows with the stock text "Skip Tutorial";
 *   - clicking it opens the message box with "Leave the Tutorial?" and its question;
 *   - Yes sends 80 a6 and 80 fc 01, and the server takes the character out of the tutorial (it jacks into Richland);
 *   - after that world load Skip is hidden again.
 * The character ends in Richland, as every other e2e expects, so it reruns.
 */
import type { Hud } from '../index';
import type { MissionState } from '../../game/missions';
import type { ParityMount } from '../parity/mount';
import { SKIP_TUTORIAL } from '../../net/mission';

export interface SkipTutorialE2eOptions {
  hud: Hud;
  missions: MissionState;
  parity(): ParityMount | undefined;
  phase(): string;
  district(): number | null;
  /** Steps the character `d` units along x and turns it, and sends the position. */
  nudge(d: number): void;
  log(s: string): void;
}

const TUTORIAL = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 15000, every = 200): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(every);
  }
}
const click = (el: HTMLElement | null | undefined, what: string) => {
  if (!el) throw new Error('no ' + what);
  for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(t, { bubbles: true }));
};
const visible = (el: HTMLElement | null | undefined) => !!el && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });

export async function skipTutorialE2e(o: SkipTutorialE2eOptions) {
  const { hud, missions: ms, log } = o, data = hud.core.data, client = hud.core.client;
  const out: Record<string, unknown> = {};
  const skip = () => document.querySelector<HTMLElement>('[data-name="Chat_Text_Button_Skip"]');
  let tutorialMark = 0;
  const serverAfter = (mark: number, a: number, b: number) => client.rpcs.slice(mark).some((r) => r.src === 'self' && r.bytes[0] === a && r.bytes[1] === b);
  try {
    // 1. Into the Loading Area: die and reconstruct (81 4c -> 80 fd), as the parity e2e's release step.
    if (o.district() !== TUTORIAL) {
      hud.core.submitChat('?die', 'area');
      const P = await until(() => o.parity()?.releaseWin.win?.isOpen && o.parity(), 'ReleaseTimer.uia on death', 10000);
      await sleep(600);
      click(P.releaseWin.win!.view.node('Release_Button')?.el, 'Reconstruct');
      await until(() => o.phase() === 'loadingArea', 'the Loading Area', 30000);
      await sleep(1500);
      // 2. The tutorial (81 00: TeleportHandler.EnterTutorial answers 81 07 and loads tutorial_v2).
      // Hidden before the tutorial (the Loading Area's chat view); the tutorial's first 81 02 can come while its world
      // still loads, so this is checked here, and at arrival Skip must match whether an 81 02 came.
      out.hiddenInLoadingArea = !visible(skip()) && !ms.tutorialSkip;
      tutorialMark = client.rpcs.length;
      client.rpc(new Uint8Array([0x81, 0x00]));
      await until(() => o.phase() === 'world' && o.district() === TUTORIAL, 'the tutorial world', 90000, 250);
    }
    out.inTutorial = o.district() === TUTORIAL;
    await sleep(1000);
    const early = serverAfter(tutorialMark, 0x81, 0x02);
    out.onArrival = { toggledYet: early, visible: visible(skip()) };
    out.hiddenBefore = out.hiddenInLoadingArea !== false && (early ? ms.tutorialSkip : !visible(skip()) && !ms.tutorialSkip);
    // 3. Move and turn until the first panel reveal (81 02); the camera goal opens about 26 s in.
    const mark = client.rpcs.length;
    let d = 40;
    await until(() => { if (ms.tutorialSkip) return true; o.nudge(d); d = -d; return serverAfter(mark, 0x81, 0x02) && ms.tutorialSkip; }, 'the first 81 02 (panel reveal)', 90000, 1500);
    await sleep(500);
    const btn = skip();
    const label = data.str(SKIP_TUTORIAL.button) ?? 'Skip Tutorial';
    out.shown = { visible: visible(btn), text: btn?.textContent?.trim() ?? '', want: label };
    // 4. Skip -> the message box -> Yes.
    click(btn, 'Chat_Text_Button_Skip');
    const box = await until(() => { const t = document.querySelector<HTMLElement>('[data-name="MB_Title"]'); return t && visible(t) ? t.closest<HTMLElement>('[data-name="MB_BG"]') : null; }, 'the Leave the Tutorial? box', 5000);
    const want = { title: data.str(SKIP_TUTORIAL.title) ?? 'Leave the Tutorial?', text: data.str(SKIP_TUTORIAL.text) ?? '' };
    out.box = { title: box.querySelector('[data-name="MB_Title"]')?.textContent?.trim(), text: box.querySelector('[data-name="MB_Text"]')?.textContent?.trim(), want };
    const steps0 = ms.steps.length;
    const yesText = data.str(0x02000007) ?? 'Yes';
    const yes = [...box.querySelectorAll<HTMLElement>('.uia-artbtn')].find((b) => b.textContent?.trim() === yesText);
    click(yes, 'Yes');
    out.sent = ms.steps.slice(steps0).filter((s) => s.op === 'send').map((s) => s.detail);
    // 5. Out of the tutorial (80 fd -> 80 fe 01 -> the Loading Area -> Richland), Skip hidden after the world load.
    await until(() => o.phase() === 'world' && o.district() !== null && o.district() !== TUTORIAL, 'a world outside the tutorial', 120000, 250);
    await sleep(1500);
    out.after = { district: o.district(), visible: visible(skip()), flag: ms.tutorialSkip };
    const sh = out.shown as { visible: boolean; text: string; want: string }, bx = out.box as { title?: string; text?: string; want: typeof want };
    out.pass = !!out.inTutorial && !!out.hiddenBefore && sh.visible && (!sh.text || sh.text === sh.want) && bx.title === want.title && bx.text === want.text
      && (out.sent as string[]).some((s) => s.startsWith('80 a6')) && !(out.after as { visible: boolean }).visible && !ms.tutorialSkip;
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message, district: o.district(), phase: o.phase(), flag: ms.tutorialSkip });
  }
  log(`skiptutorial e2e: ${JSON.stringify(out)}`);
  return out;
}
