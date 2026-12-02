/**
 * play.html?e2e=statusart: PARITY-GAPS #21 (Status_Base.uia CUIFX widgets + full-body character preview).
 *
 * Opens the Status window, verifies:
 *  1. All 8 Status_Base.uia CUIFX widgets (CUIFX-0/2/3/4/5/6/7/8) load from fx_packed.fxb, mount their canvases with
 *     the expected blend modes (additive for brain/counters/DNA, alpha for rings/buttons), draw non-zero pixels, and
 *     animate over time (brain frame cycling + counters/DNA V-scroll).
 *  2. StatusBase_CharacterRenderPlaceholder draws the full-body character (not overwritten by Player_Image_Portrait's
 *     camera/clear): portrait corner keeps RGB(48,80,144), Status preview corners stay transparent (alpha 0), and
 *     sampling vertically across upper/middle/lower bands of the Status preview hits drawn character pixels while left
 *     and right edges stay empty.
 *  3. Closing Status stops the CUIFX loop (running === false) and tears down the Status preview canvas.
 */
import type { Hud } from '../index';
import { PORTRAIT_FRAME, PORTRAIT_WIDGET, STATUS_PREVIEW_WIDGET } from '../../game/character-preview';
import { STATUS_BASE_FX_WIDGETS, type StatusFxController } from './status-fx';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 15000, every = 150): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(every);
  }
}

export interface StatusArtE2eOptions {
  hud: Hud;
  log(s: string): void;
}

export async function statusArtE2e(o: StatusArtE2eOptions) {
  const out: Record<string, unknown> = {};
  const uia = () => (window as any).mxoUia as { statusFx?: StatusFxController } | undefined;
  const preview = () => (window as any).mxoPlay?.preview as {
    info(): { canvases: number; model: string | null; targets: { widget?: string; width: number; height: number; frames: number; camera: string }[] };
    sampleTarget(widget: string, x: number, y: number, ms?: number): Promise<number[] | null>;
  } | undefined;

  try {
    o.hud.toggle('inventory', false);
    o.hud.toggle('character', true);

    // 1. Wait for all 8 CUIFX widgets to load and draw at least 2 frames
    const fxInfo0 = await until(() => {
      const fx = uia()?.statusFx;
      if (!fx) return null;
      const info = fx.info();
      if (!info.loaded || info.frames < 2 || info.widgets.length < STATUS_BASE_FX_WIDGETS.length) return null;
      return info;
    }, 'Status_Base CUIFX widgets loaded and drawing', 15000);

    const fxCtrl = uia()!.statusFx!;
    const brainHash0 = fxCtrl.checksum('CUIFX-0');
    const countersHash0 = fxCtrl.checksum('CUIFX-3');
    const dnaHash0 = fxCtrl.checksum('CUIFX-4');

    // Wait ~700ms so brain (2 fps) advances >=1 frame and counters/DNA scroll visibly
    await sleep(750);
    const fxInfo1 = fxCtrl.info();
    const brainHash1 = fxCtrl.checksum('CUIFX-0');
    const countersHash1 = fxCtrl.checksum('CUIFX-3');
    const dnaHash1 = fxCtrl.checksum('CUIFX-4');

    const byName = new Map(fxInfo1.widgets.map((w) => [w.name, w]));
    const allNamesOk = STATUS_BASE_FX_WIDGETS.every((n) => byName.has(n));
    const blendsOk = ['CUIFX-0', 'CUIFX-3', 'CUIFX-4'].every((n) => byName.get(n)?.blend === 'add')
      && ['CUIFX-2', 'CUIFX-5', 'CUIFX-6', 'CUIFX-7', 'CUIFX-8'].every((n) => byName.get(n)?.blend === 'alpha');
    const drawnOk = ['CUIFX-0', 'CUIFX-2', 'CUIFX-3', 'CUIFX-4'].every((n) => (byName.get(n)?.nonZeroPixels ?? 0) > 50);
    const animOk = brainHash0 !== brainHash1 && countersHash0 !== countersHash1 && dnaHash0 !== dnaHash1;

    out.fx = {
      frames0: fxInfo0.frames,
      frames1: fxInfo1.frames,
      running: fxInfo1.running,
      allNamesOk,
      blendsOk,
      drawnOk,
      animOk,
      widgets: fxInfo1.widgets.map((w) => ({
        name: w.name, blend: w.blend, size: [w.canvasW, w.canvasH], nonZeroPixels: w.nonZeroPixels,
      })),
    };

    // 2. Verify StatusBase_CharacterRenderPlaceholder renders full body (not portrait overwrite)
    const statusTarget = await until(() => {
      const p = preview()?.info();
      if (!p?.model) return null;
      const st = p.targets.find((t) => t.widget === STATUS_PREVIEW_WIDGET && t.frames >= 2);
      const po = p.targets.find((t) => t.widget === PORTRAIT_WIDGET && t.frames >= 2);
      return st && po ? st : null;
    }, 'Status character preview and portrait drawing together', 20000);

    const p = preview()!;
    const portraitCorner = await p.sampleTarget(PORTRAIT_WIDGET, 0, 0);
    const statusCorner = await p.sampleTarget(STATUS_PREVIEW_WIDGET, 0, 0);
    const statusRightEdge = await p.sampleTarget(STATUS_PREVIEW_WIDGET, Math.max(0, statusTarget.width - 2), Math.floor(statusTarget.height / 2));

    // Scan horizontal strip at upper/mid/lower body heights to detect character pixels regardless of spin yaw
    const scanRow = async (yFrac: number) => {
      const y = Math.floor(statusTarget.height * yFrac);
      let hits = 0;
      for (const xFrac of [0.35, 0.42, 0.5, 0.58, 0.65]) {
        const px = await p.sampleTarget(STATUS_PREVIEW_WIDGET, Math.floor(statusTarget.width * xFrac), y);
        if (px && px[3] > 20) hits++;
      }
      return hits;
    };
    const [upperHits, midHits, lowerHits] = [await scanRow(0.22), await scanRow(0.5), await scanRow(0.8)];
    const wantBg = [...PORTRAIT_FRAME.background];
    const portraitBgOk = !!portraitCorner && portraitCorner[3] === 255
      && portraitCorner.slice(0, 3).every((v, i) => Math.abs(v - wantBg[i]) <= 3);
    const statusClearOk = !!statusCorner && statusCorner[3] === 0 && !!statusRightEdge && statusRightEdge[3] === 0;
    const fullBodyOk = upperHits > 0 && midHits > 0 && lowerHits > 0;

    out.character = {
      size: [statusTarget.width, statusTarget.height],
      camera: statusTarget.camera,
      portraitCorner,
      portraitBgOk,
      statusCorner,
      statusRightEdge,
      statusClearOk,
      bandHits: { upper: upperHits, mid: midHits, lower: lowerHits },
      fullBodyOk,
    };

    // 3. Close Status and verify zero idle cost
    o.hud.toggle('character', false);
    await until(() => {
      const fx = uia()?.statusFx?.info();
      const pr = preview()?.info();
      return fx && !fx.running && pr && !pr.targets.some((t) => t.widget === STATUS_PREVIEW_WIDGET);
    }, 'Status FX stopped and preview removed after close', 5000);
    out.closedClean = true;

    out.pass = fxInfo1.running && allNamesOk && blendsOk && drawnOk && animOk
      && portraitBgOk && statusClearOk && fullBodyOk && !!out.closedClean;
  } catch (e) {
    o.hud.toggle('character', false);
    Object.assign(out, { pass: false, error: (e as Error).message });
  }
  o.log(`statusart e2e: ${JSON.stringify(out)}`);
  return out;
}
