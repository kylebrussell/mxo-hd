/**
 * play.html?e2e=emptyslots: the ability bar's slots as client.dll's toolbar view shows them (./toolbar-slots.ts). In
 * the world, on the first pane: a slot with an ability shows its button (frame and icon); an empty slot shows no
 * button, only the strip and its number; no slot shows the static animation (Image_IconStatic). Both rows when the
 * second is on. With nothing loaded it loads one owned ability for the check and unloads it after.
 */
import type { Hud } from '../index';
import { abilities } from '../../combat/e2e-abilities';

export interface EmptySlotsE2eOptions { hud: Hud; log(s: string): void }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const el = (name: string) => document.querySelector<HTMLElement>(`[data-name="${name}"]`);
/** Drawn: in the page, and neither it nor a parent hidden. */
const drawn = (name: string) => { const e = el(name); return !!e && e.getClientRects().length > 0 && !e.closest('.uia-hidden'); };

export async function emptySlotsE2e(o: EmptySlotsE2eOptions) {
  const out: Record<string, unknown> = {};
  try {
    const st = o.hud.core.state;
    const t0 = performance.now();
    while (!(el('Button_Item1') && st.known.length > 0)) {
      if (performance.now() - t0 > 30000) throw new Error('timed out waiting for the bar and the known abilities');
      await sleep(200);
    }
    await sleep(1000);
    // a filled slot to compare with: load one owned ability if none is loaded (unloaded again at the end)
    const ab = abilities(o.hud);
    let loadedHere: number | null = null;
    if (st.loaded.size === 0) {
      for (const k of st.known.filter((k) => (k.descriptor >>> 0) >= 0x80000000)) {
        if ((await ab.load([k.id])).length === 0) { loadedHere = k.id; break; }
      }
      out.loadedHere = loadedHere;
      await sleep(1000);
    }
    const loaded = [...st.loaded.entries()].sort((a, b) => a[0] - b[0]);
    const rows: Record<string, unknown>[] = [];
    let ok = true, filled = 0, empty = 0;
    for (const row of [0, 1] as const) {
      const sfx = row ? '_alt' : '';
      if (row && !drawn('Image_ToolBar_alt')) continue; // the second row is off
      for (let i = 1; i <= 10; i++) {
        const has = !!loaded[row * 10 + i - 1];
        const r = { slot: `${row + 1}:${i}`, ability: has ? loaded[row * 10 + i - 1][1].id : null, button: drawn('Button_Item' + i + sfx),
          iconStatic: drawn(row ? `Image_IconStatic_${i}_alt` : 'Image_IconStatic_' + i), number: drawn('Image_Number' + i + sfx) };
        if (has) filled++; else empty++;
        if (r.button !== has || r.iconStatic || !r.number) { ok = false; rows.push(r); }
      }
    }
    Object.assign(out, { filled, empty, wrong: rows });
    out.pass = ok && filled > 0 && empty > 0;
    if (loadedHere !== null) await ab.unload([loadedHere]);
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message });
  }
  o.log(`emptyslots e2e: ${JSON.stringify(out)}`);
  return out;
}
