/**
 * play.html?e2e=itemtips: bag slots show the stock item tooltip record (FormatTooltip 0x621eea70) in MouseText.uia
 * (./item-mousetext.ts, ../uia/mouse-text.ts), as viewinventory.cpp sets it (0x620bee00):
 *  1. The Code Compiler Tool (1271, not stackable): MT_Title is its name, MT_Image its icon, MT_Statistics the
 *     0x621eea70 lines ("Range: 6m" …), MT_Stability and the three purity pips from the slot descriptor's top byte
 *     (stability 0 at 14,43 11x12; a pip at 7,58 4x4 when lit, 1,58 unlit), MT_Quantity hidden; the frame counts
 *     MT_Quantity's width (+4).
 *  2. A Code Bit stack (7332, a CodeFragment: stackable; ?additem adds one, so up to three): MT_Quantity and
 *     MT_Image read "x<count>" (0xb2000057), no
 *     stability or pips.
 *  3. The browser's own title box is held back on hover (title restored on leave).
 */
import type { Hud } from '../index';
import { TOOLTIP_DELAY_MS, MT_STABILITY_SRC, MT_QUANTITY_STR } from '../uia/mouse-text';

export interface ItemTipsE2eOptions { hud: Hud; log(s: string): void }

const COMPILER = 1271;
const CODE_BIT = 7332;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 15000, step = 50): Promise<T> {
  const end = performance.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() > end) throw new Error('timed out waiting for ' + what);
    await sleep(step);
  }
}
const frameEl = () => q('[data-mousetext="1"]');
const visible = () => { const f = frameEl(); return !!f && f.style.display !== 'none' && f.getBoundingClientRect().width > 0; };
const node = (n: string) => frameEl()?.querySelector<HTMLElement>(`[data-name="${n}"]`) ?? null;
const textOf = (n: string) => node(n)?.querySelector<HTMLElement>('.uia-text')?.dataset.src ?? '';
const shown = (n: string) => { const e = node(n); return !!e && !e.closest('.uia-hidden'); };
const spriteOf = (n: string) => node(n)?.querySelector<HTMLElement>('.uia-mt-sprite')?.dataset.src ?? '';
const px = (v: string) => Math.round(parseFloat(v) || 0);

function hover(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  const p = { clientX: Math.round(r.left + r.width / 2), clientY: Math.round(r.top + r.height / 2) };
  el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, ...p }));
  dispatchEvent(new PointerEvent('pointermove', { bubbles: true, ...p }));
}
const currentItemsFields = (goid: number) => (window as unknown as { mxoItems?: { cx: { itemFieldsNow(g: number): unknown } } }).mxoItems?.cx.itemFieldsNow(goid);
const leave = (el: HTMLElement) => el.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: null }));

export async function itemTipsE2e(o: ItemTipsE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const out: Record<string, unknown> = {};
  const slotOf = (goid: number) => [...st.inventory.values()].find((i) => i.goid === goid && i.slot >= 1 && i.slot <= 16)?.slot;
  const cellOf = (goid: number) => { const s = slotOf(goid); return s ? q(`.uia-cell[data-slot="${s}"]`) : null; };
  let opened = false;
  try {
    await until(() => !!frameEl(), 'MouseText.uia mounted', 25000);
    await hud.data.ready;
    for (const g of [COMPILER, CODE_BIT]) {
      if (!slotOf(g)) { hud.send.chat(`?additem ${g}`); await until(() => slotOf(g), `item ${g} in Bag 1`, 10000); }
    }
    if (!q('[data-name="Inventory_Base"]') || q('[data-name="Inventory_Base"]')!.closest('.uia-hidden')) { hud.toggle('inventory', true); opened = true; }
    q('[data-name="Inventory_Option_Bag1"]')?.click();
    // the record is complete once the GOB fields have loaded (the slot repaints then)
    const comp = await until(() => { const c = cellOf(COMPILER); return c?.dataset.mt === '1' ? c : null; }, 'compiler slot record', 10000);
    await sleep(400);

    // 1. non-stackable: stability 0 and three unlit pips
    const title = comp.getAttribute('title');
    const t0 = performance.now();
    hover(comp);
    const held = !comp.hasAttribute('title');
    await until(() => visible() && textOf('MT_Title') !== '', 'compiler tooltip', 3000, 20);
    const delay = Math.round(performance.now() - t0);
    const f = frameEl()!;
    const named = await hud.data.item(COMPILER);
    // the slot's descriptor top byte: stability >> 4 & 7, purity >> 2 & 3 (0x621eedc1)
    const pb = st.inventory.get(slotOf(COMPILER)!)!.purity & 0xff;
    const wantStab = pb & 0x80 ? 0 : (pb >> 4) & 7, wantPurity = pb & 0x80 ? 0 : (pb >> 2) & 3;
    const stab = MT_STABILITY_SRC[wantStab];
    const c1 = {
      delay, held, title: textOf('MT_Title'), want: named.name, statistics: textOf('MT_Statistics'),
      image: shown('MT_Image'), icon: !!node('MT_Image')?.querySelector<HTMLElement>('.uia-mt-icon')?.style.backgroundImage,
      quantity: shown('MT_Quantity'), stability: shown('MT_Stability') ? spriteOf('MT_Stability') : null,
      pips: [0, 1, 2].map((i) => (shown('MT_Purity' + i) ? spriteOf('MT_Purity' + i) : null)),
      frameW: px(f.style.width), titleW: px(node('MT_Title')!.style.width), statsW: px(node('MT_Statistics')!.style.width),
      dataset: { stability: f.dataset.mtStability, purity: f.dataset.mtPurity },
    };
    // width: 64 (image) + max(title + 33 + 4, statistics) + 20
    const wantW = 64 + Math.max(c1.titleW + 37, c1.statsW) + 20;
    out.compiler = { ...c1, wantW, pass: delay >= TOOLTIP_DELAY_MS - 40 && held && c1.title === named.name && /Range/.test(c1.statistics)
      && c1.image && c1.icon && !c1.quantity && c1.stability === `${stab.x},${stab.y},11,12`
      && c1.pips.every((p, i) => p === `${i < wantPurity ? 7 : 1},58,4,4`) && c1.frameW === wantW, purityByte: pb };

    // 2. a stack of Code Bits: quantity, no stability
    // ?additem adds one: stack a few (the server joins a stack with room, 69 01)
    for (let g = 0; g < 4 && st.inventory.get(slotOf(CODE_BIT)!)!.count < 3; g++) {
      const before = st.inventory.get(slotOf(CODE_BIT)!)!.count;
      hud.send.chat(`?additem ${CODE_BIT}`);
      await until(() => (st.inventory.get(slotOf(CODE_BIT)!)?.count ?? 0) > before, 'code bit stacked', 8000);
    }
    const count = st.inventory.get(slotOf(CODE_BIT)!)!.count;
    const bit = await until(() => { const c = cellOf(CODE_BIT); return c?.dataset.mt === '1' ? c : null; }, 'code bit slot record', 10000);
    // "x%I" (0xb2000057)
    const wantQ = (hud.data.str(MT_QUANTITY_STR) ?? '%I').replace(/%[IiUuDd]/, String(count));
    hover(bit);
    try { await until(() => visible() && textOf('MT_Quantity') === wantQ, 'code bit quantity', 3000, 10); }
    catch (e) { out.codeBitDebug = { count, title: textOf('MT_Title'), q: textOf('MT_Quantity'), visible: visible(), mt: bit.dataset.mt, fields: currentItemsFields(CODE_BIT) }; throw e; }
    out.codeBit = { count, wantQ, quantity: textOf('MT_Quantity'), imageText: textOf('MT_Image'), stability: shown('MT_Stability'), pips: shown('MT_Purity0'),
      pass: count > 1 && textOf('MT_Image') === wantQ && shown('MT_Quantity') && !shown('MT_Stability') && !shown('MT_Purity0') };

    // 3. leave: hidden and titles back
    leave(bit);
    await until(() => !visible(), 'hidden after leaving', 2000, 10);
    out.leave = { restored: comp.getAttribute('title') === title && bit.hasAttribute('title'), pass: comp.getAttribute('title') === title && bit.hasAttribute('title') };

    const parts = [out.compiler, out.codeBit, out.leave] as { pass: boolean }[];
    out.pass = parts.every((p) => p.pass);
  } catch (e) {
    out.pass = false;
    out.error = e instanceof Error ? e.message : String(e);
  } finally {
    const any = q('[data-mt-held]');
    if (any) leave(any);
    if (opened) hud.toggle('inventory', false);
  }
  (window as unknown as { __mxoE2e?: unknown }).__mxoE2e = out;
  log('E2E itemtips: ' + JSON.stringify(out));
  return out;
}
