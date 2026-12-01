/**
 * play.html?e2e=tacticslots: the ability bar's Force Combat and Free Fire slots (./toolbar-tactics.ts). In the world:
 * neither static is drawn; with no Free Fire weapon the Free Fire icon is Toolbar_EmptySlot_REF's image (the fist).
 * With dev commands (MXO_DEV_COMMANDS=1) it then adds a pistol (`?additem 2565`): the combat layer makes an arriving
 * gun the Free Fire weapon, and the icon becomes the pistol's.
 */
import type { Hud } from '../index';

export interface TacticSlotsE2eOptions { hud: Hud; freeFireSlot(): number | undefined; log(s: string): void }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const el = (name: string) => document.querySelector<HTMLElement>(`[data-name="${name}"]`);
const drawn = (name: string) => { const e = el(name); return !!e && e.getClientRects().length > 0 && !e.closest('.uia-hidden'); };
function look() {
  const icon = el('Image_Icon_FreeFire');
  return { statics: { forceCombat: drawn('Image_IconStatic_ForceCombat'), freeFire: drawn('Image_IconStatic_FreeFire') },
    kind: icon?.dataset.freefire ?? null, image: icon ? getComputedStyle(icon).backgroundImage.slice(0, 40) : null,
    position: icon ? getComputedStyle(icon).backgroundPosition : null };
}

export async function tacticSlotsE2e(o: TacticSlotsE2eOptions) {
  const out: Record<string, unknown> = {};
  try {
    const t0 = performance.now();
    while (!el('Image_Icon_FreeFire')?.dataset.freefire) {
      if (performance.now() - t0 > 30000) throw new Error('timed out waiting for the Free Fire slot');
      await sleep(200);
    }
    await sleep(500);
    out.before = { slot: o.freeFireSlot(), ...look() };
    const b = out.before as ReturnType<typeof look> & { slot?: number };
    const fistsOk = b.kind === 'fists' && /^url\("blob:/.test(b.image ?? '') && b.position !== '0% 0%';
    // a pistol arriving becomes the Free Fire weapon (dev commands only)
    const slot0 = o.freeFireSlot();
    o.hud.core.send.chat('?additem 2565');
    const t1 = performance.now();
    while (o.freeFireSlot() === slot0 && performance.now() - t1 < 6000) await sleep(200);
    const picked = o.freeFireSlot() !== slot0;
    if (picked) {
      const t2 = performance.now();
      while (el('Image_Icon_FreeFire')?.dataset.freefire !== 'item' && performance.now() - t2 < 5000) await sleep(200);
      await sleep(1500); // the icon arrives with the item's name lookup
      out.after = { slot: o.freeFireSlot(), ...look() };
    } else out.after = { skipped: 'no Free Fire weapon picked (dev commands off, or one was already chosen)' };
    const a = out.after as ReturnType<typeof look>;
    const itemOk = !picked || (a.kind === 'item' && /^url\("data:image/.test(a.image ?? '') && !a.statics.freeFire);
    out.pass = !b.statics.forceCombat && !b.statics.freeFire && (b.slot === undefined || b.slot === 0x6b ? fistsOk : b.kind === 'item') && itemOk;
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message });
  }
  o.log(`tacticslots e2e: ${JSON.stringify(out)}`);
  return out;
}
