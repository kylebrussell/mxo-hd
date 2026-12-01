/**
 * play.html?e2e=portrait: the player window's portrait (src/game/character-preview.ts PORTRAIT_WIDGET), your own
 * character's face as client.dll draws it in Player.uia's Player_Image_Portrait. In the world, with no window open:
 * the preview must draw one canvas over the portrait widget, with the portrait camera (0, 167, -80, 20 degrees),
 * keep drawing (frames rise at about PORTRAIT_FPS), and cover the widget. With the Status window open it draws the
 * body there too and keeps the portrait.
 */
import type { Hud } from '../index';
import { PORTRAIT_FPS, PORTRAIT_FRAME, PORTRAIT_WIDGET, portraitCamera, portraitViewport } from '../../game/character-preview';

type Info = { frames: number; model: string | null; canvases: number; targets: { widget?: string; width: number; height: number; frames: number; camera?: string; background?: number[]; viewport?: { x: number; y: number; w: number; h: number } }[] };
export interface PortraitE2eOptions { hud: Hud; preview(): Info | undefined; sample?(x: number, y: number): Promise<number[] | null>; log(s: string): void }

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

export async function portraitE2e(o: PortraitE2eOptions) {
  const out: Record<string, unknown> = {};
  const portrait = () => o.preview()?.targets.find((t) => t.widget === PORTRAIT_WIDGET);
  try {
    for (const w of ['character', 'inventory'] as const) o.hud.toggle(w, false);
    const t0 = await until(() => { const p = o.preview(); return p?.model && portrait() ? portrait() : null; }, 'the portrait drawn with your model', 20000);
    const f0 = t0.frames, at = performance.now();
    await sleep(3000);
    const t1 = portrait()!;
    const fps = (t1.frames - f0) / ((performance.now() - at) / 1000);
    const el = document.querySelector<HTMLElement>(`[data-name="${PORTRAIT_WIDGET}"]`);
    const canvas = el?.querySelector<HTMLCanvasElement>('canvas.mxo-char-preview');
    const wr = el?.getBoundingClientRect(), cr = canvas?.getBoundingClientRect();
    const covers = !!wr && !!cr && Math.abs(wr.width - cr.width) < 1 && Math.abs(wr.height - cr.height) < 1 && Math.abs(wr.left - cr.left) < 1 && Math.abs(wr.top - cr.top) < 1;
    // The frame: cleared to RGB (48, 80, 144), the face drawn 2 in from the edges (0x62008ca0). The canvas's corner pixel,
    // read back from the next frame the preview draws, is outside the face's viewport.
    const corner = (await o.sample?.(0, 0)) ?? null;
    // and the middle shows the face, not the background
    const middle = (await o.sample?.(Math.floor(t0.width / 2), Math.floor(t0.height / 2))) ?? null;
    const wantBg = [...PORTRAIT_FRAME.background];
    const cornerOk = !!corner && corner[3] === 255 && corner.slice(0, 3).every((v, i) => Math.abs(v - wantBg[i]) <= 3);
    out.portrait = { model: o.preview()?.model, camera: t1.camera, want: portraitCamera(), size: [t1.width, t1.height], fps: +fps.toFixed(1), covers, alone: o.preview()?.canvases,
      background: t1.background, viewport: t1.viewport, wantViewport: portraitViewport(t1.width, t1.height), corner, cornerOk, middle, faceDrawn: !!middle && middle.slice(0, 3).some((v, i) => Math.abs(v - wantBg[i]) > 12) };
    // The Status window draws the body; the portrait stays.
    o.hud.toggle('character', true);
    const both = await until(() => { const p = o.preview(); return p && p.canvases >= 2 && p.targets.some((t) => t.camera === 'body') ? p : null; }, 'the Status preview beside the portrait', 10000).catch(() => null);
    out.withStatus = both ? both.targets.map((t) => ({ widget: t.widget, camera: t.camera })) : null;
    o.hud.toggle('character', false);
    const p = out.portrait as { camera?: string; fps: number; covers: boolean; alone?: number; background?: number[]; cornerOk: boolean; corner: number[] | null; faceDrawn: boolean };
    out.pass = p.camera === 'portrait' && JSON.stringify(p.background) === JSON.stringify(wantBg) && p.cornerOk && p.faceDrawn && p.fps > 2 && p.fps <= PORTRAIT_FPS + 2 && p.covers && p.alone === 1 && !!both && both.targets.some((t) => t.camera === 'portrait');
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message, preview: o.preview() });
  }
  o.log(`portrait e2e: ${JSON.stringify(out)}`);
  return out;
}
