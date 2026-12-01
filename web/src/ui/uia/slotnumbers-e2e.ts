/**
 * play.html?e2e=slotnumbers: the ability bar's slot numbers are the pieces of the toolbar texture client.dll cuts
 * for them (./toolbar-numbers.ts): every Image_Number (both rows) shows its rect, and those pixels are the grey digits
 * ("1".."10" on the first row, "Ctl1".."Ctl10" on the second), not the layout's yellow ones. The colour is read back
 * from the texture the element draws.
 */
import type { Hud } from '../index';
import { toolbarNumberRect } from './toolbar-numbers';

export interface SlotNumbersE2eOptions { hud: Hud; log(s: string): void }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const el = (name: string) => document.querySelector<HTMLElement>(`[data-name="${name}"]`);

/** The mean colour of the opaque pixels in a rect of an image (by URL), and its brightest pixel (the glyph's face). */
async function meanColour(url: string, r: { x: number; y: number; w: number; h: number }) {
  const img = new Image();
  img.src = url;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0);
  const d = g.getImageData(r.x, r.y, r.w, r.h).data;
  let n = 0, best = -1; const sum = [0, 0, 0]; let brightest = [0, 0, 0];
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128) {
    n++; for (let k = 0; k < 3; k++) sum[k] += d[i + k];
    const l = d[i] + d[i + 1] + d[i + 2];
    if (l > best) { best = l; brightest = [d[i], d[i + 1], d[i + 2]]; }
  }
  return { n, rgb: sum.map((v) => (n ? Math.round(v / n) : 0)), brightest, size: [img.naturalWidth, img.naturalHeight] };
}
/** Yellow: red and green well above blue. Grey: the three within a small range. */
const yellow = (c: number[]) => c[0] > 120 && c[1] > 120 && c[2] < c[0] * 0.5;
const grey = (c: number[]) => Math.max(...c) - Math.min(...c) < 40;

export async function slotNumbersE2e(o: SlotNumbersE2eOptions) {
  const out: Record<string, unknown> = {};
  try {
    const t0 = performance.now();
    while (!el('Image_Number10')?.dataset.cut) {
      if (performance.now() - t0 > 30000) throw new Error('timed out waiting for the cut slot numbers');
      await sleep(200);
    }
    const wrong: unknown[] = [];
    let url = '';
    for (const row of [0, 1] as const) for (let i = 0; i < 10; i++) {
      const n = el('Image_Number' + (i + 1) + (row ? '_alt' : ''));
      if (!n) { wrong.push({ row, i, missing: true }); continue; }
      if (n.dataset.cut !== `${row}:${i}`) wrong.push({ row, i, cut: n.dataset.cut });
      // background-position is minus the rect's corner (scaled to the widget, 18x8 for a 17x8 rect)
      const [px, py] = getComputedStyle(n).backgroundPosition.split(' ').map(parseFloat);
      const r = toolbarNumberRect(row, i), sx = n.offsetWidth / r.w, sy = n.offsetHeight / r.h;
      if (Math.abs(-px / sx - r.x) > 0.5 || Math.abs(-py / sy - r.y) > 0.5) wrong.push({ row, i, position: [px, py], want: [r.x, r.y], scale: [sx, sy] });
      url ||= /url\("?([^")]+)"?\)/.exec(getComputedStyle(n).backgroundImage)?.[1] ?? '';
    }
    const first = await meanColour(url, toolbarNumberRect(0, 0)), second = await meanColour(url, toolbarNumberRect(1, 0));
    // the layout's own Image_Number1 / Image_Number1_alt rects: the yellow rows
    const layoutFirst = await meanColour(url, { x: 248, y: 69, w: 18, h: 8 }), layoutSecond = await meanColour(url, { x: 248, y: 39, w: 17, h: 9 });
    Object.assign(out, { wrong, first, second, layoutFirst, layoutSecond });
    out.pass = wrong.length === 0 && first.n > 0 && second.n > 0 && grey(first.brightest) && grey(second.brightest) && first.brightest[0] > 100 && yellow(layoutFirst.brightest) && yellow(layoutSecond.brightest);
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message });
  }
  o.log(`slotnumbers e2e: ${JSON.stringify(out)}`);
  return out;
}
