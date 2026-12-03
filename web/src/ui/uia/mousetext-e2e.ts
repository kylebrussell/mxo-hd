/**
 * play.html?e2e=mousetext: the stock cursor tooltip, MouseText.uia (0x02000099), as client.dll's cursor view draws it
 * (./mouse-text.ts), in place of the browser's own `title` box.
 *
 *  1. Tabs.uia Tab_Button_Options (Tooltip_ID "Options Panel"): on hover its `title` is held back at once (no browser
 *     box); MT_Frame is still hidden at 300 ms and shows after the 0.66 s ToolTipDelay; MT_Title reads "Options
 *     Panel", MT_Image is hidden, MT_Frame is title + 16 by title + 12 and sits 16 right and 48 below the mouse.
 *  2. Within the grace, the ToolBar slot holding Awakened (2): shows at once (no new delay) with MT_Image (the icon),
 *     the name in MT_Title and "Level n/50" in MT_Description, texts right of the image.
 *  3. Button_Force_Combat: the mode-1 record (no image, "Self Defense" + the MouseOverTextAddition line).
 *  4. A title change while hovered (SetToolTip's MCRf) refills MT_Title and is held back again.
 *  5. Leaving the HUD hides the window and puts every title back; after the grace, Compass_Button_Character waits the
 *     full delay again.
 *  6. Near the bottom-right corner the window is pulled left and goes above the cursor.
 */
import type { Hud } from '../index';
import { abilities } from '../../combat/e2e-abilities';
import { TOOLTIP_DELAY_MS, mouseTextPosition, mouseTextOf } from './mouse-text';
import { uiScale } from '../prefs';

export interface MouseTextE2eOptions { hud: Hud; log(s: string): void }

const AWAKENED = 2;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 15000, step = 40): Promise<T> {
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
const px = (v: string) => Math.round(parseFloat(v) || 0);

function pointAt(el: HTMLElement, fx = 0.5, fy = 0.5) {
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + r.width * fx), y: Math.round(r.top + r.height * fy) };
}
function hoverEl(el: HTMLElement, p = pointAt(el)) {
  el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, clientX: p.x, clientY: p.y }));
  dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: p.x, clientY: p.y }));
  return p;
}
function leaveAll(from: HTMLElement) {
  from.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: null }));
}
function paneNum(): number {
  return Number(q('[data-name="Text_ToolBar_Pane"] .uia-text')?.dataset.src ?? q('[data-name="Text_ToolBar_Pane"]')?.textContent?.trim()) || 1;
}
/** Where the window should be for the mouse at client point p (design px), per client.dll 0x62099640. */
function expectedAt(p: { x: number; y: number }) {
  const f = frameEl()!;
  const s = (window as unknown as { mxoUia?: { mouseText?: { state: { plan?: { frame: { w: number; h: number } } } } } }).mxoUia?.mouseText?.state.plan?.frame ?? { w: 0, h: 0 };
  const screen = f.parentElement!.getBoundingClientRect();
  const k = uiScale();
  return mouseTextPosition(Math.round((p.x - screen.left) / k), Math.round((p.y - screen.top) / k), s, { w: innerWidth / k, h: innerHeight / k });
}

export async function mouseTextE2e(o: MouseTextE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const ab = abilities(hud);
  const out: Record<string, unknown> = {};
  let loadedHere: number[] = [];
  let steppedPane = false;
  const opt = () => q('[data-name="Tab_Button_Options"]');
  try {
    await until(() => !!frameEl() && !!opt() && !!q('[data-name="Button_Force_Combat"]') && st.known.length > 0, 'HUD with MouseText.uia mounted', 25000);
    await hud.data.ready;

    // 1. delayed title-only tooltip
    const optEl = opt()!;
    const optTitle = optEl.getAttribute('title');
    const t0 = performance.now();
    const p1 = hoverEl(optEl);
    const titleHeld = !optEl.hasAttribute('title');
    await sleep(300);
    const hiddenAt300 = !visible();
    await until(() => visible(), 'MouseText after the delay', 3000, 20);
    const delayMs = Math.round(performance.now() - t0);
    const f = frameEl()!, title = node('MT_Title')!;
    const want = expectedAt(p1);
    const frameW = px(f.style.width), frameH = px(f.style.height);
    const titleW = px(title.style.width), titleH = px(title.style.height);
    out.delayed = {
      nativeTitle: optTitle, titleHeld, hiddenAt300, delayMs,
      title: textOf('MT_Title'), imageShown: shown('MT_Image'),
      frame: { w: frameW, h: frameH }, titleBox: { x: px(title.style.left), y: px(title.style.top), w: titleW, h: titleH },
      at: { x: Number(f.dataset.x), y: Number(f.dataset.y) }, want,
    };
    const d = out.delayed as Record<string, unknown>;
    d.pass = optTitle === 'Options Panel' && titleHeld && hiddenAt300 && delayMs >= TOOLTIP_DELAY_MS - 40
      && textOf('MT_Title') === 'Options Panel' && !shown('MT_Image')
      && frameW === titleW + 16 && frameH === titleH + 12 && px(title.style.left) === 10 && px(title.style.top) === 6
      && Number(f.dataset.x) === want.x && Number(f.dataset.y) === want.y;

    // 2. Awakened's ToolBar slot within the grace: no new delay, icon + name + level
    if (!ab.loadedIds().has(AWAKENED)) {
      const failed = await ab.load([AWAKENED]);
      if (failed.length) throw new Error('failed to load Awakened');
      loadedHere = [AWAKENED];
    }
    const sorted = () => [...st.loaded.entries()].sort((a, b) => a[0] - b[0]);
    await until(() => sorted().some(([, a]) => a.id === AWAKENED), 'Awakened on the ToolBar', 10000);
    const idx = sorted().findIndex(([, a]) => a.id === AWAKENED);
    const slot = (idx % 10) + 1;
    for (let g = 0; g < 10 && paneNum() !== Math.floor(idx / 10) + 1; g++) { q('[data-name="Button_ToolBar_Next"]')?.click(); steppedPane = true; await sleep(80); }
    // the slot's record once the ability's name and icon have loaded (the slot shows a placeholder before)
    const named = await hud.data.ability(AWAKENED);
    const btn = await until(() => { const b = q(`[data-name="Button_Item${slot}"]`); const r = b && mouseTextOf(b); return r && r.title === named.name && r.icon ? b : null; }, 'Awakened slot record', 8000);
    // re-arm the grace (the ability load may have taken longer than 0.66 s): back on the Options tab first
    // (loading an ability can rebuild the HUD: query the elements again)
    const optEl2 = opt()!;
    hoverEl(optEl2); await until(() => visible(), 'Options tooltip again', 3000, 20);
    leaveAll(optEl2);
    const t1 = performance.now();
    hoverEl(btn);
    await until(() => visible() && textOf('MT_Title') !== 'Options Panel', 'ability tooltip', 2000, 10);
    const graceMs = Math.round(performance.now() - t1);
    const ab2 = { title: textOf('MT_Title'), description: textOf('MT_Description'), statistics: textOf('MT_Statistics'), imageShown: shown('MT_Image'),
      imageIcon: !!node('MT_Image')?.querySelector<HTMLElement>('.uia-mt-icon')?.style.backgroundImage, titleX: px(node('MT_Title')!.style.left), graceMs, nativeHeld: !btn.hasAttribute('title') };
    out.ability = { ...ab2, want: named.name, pass: ab2.title === named.name && /^Level \d+\/\d+$/.test(ab2.description) && ab2.imageShown && ab2.imageIcon && ab2.titleX === 74 && graceMs < 300 && ab2.nativeHeld };

    // 3. Force Combat: mode 1
    const fc = q('[data-name="Button_Force_Combat"]')!;
    hoverEl(fc);
    await until(() => visible() && textOf('MT_Title') === 'Self Defense', 'Force Combat tooltip', 2000, 10);
    out.forceCombat = { title: textOf('MT_Title'), statistics: textOf('MT_Statistics'), mode: frameEl()!.dataset.mtMode, imageShown: shown('MT_Image') };
    const fcOut = out.forceCombat as Record<string, unknown>;
    fcOut.pass = fcOut.mode === '1' && !fcOut.imageShown && /hand to hand/.test(String(fcOut.statistics));

    // 4. a tooltip change while hovered (MCRf)
    const comp = q('[data-name="Compass_Button_Character"]')!;
    hoverEl(comp);
    await until(() => visible() && textOf('MT_Title') === 'Character', 'compass tooltip', 2000, 10);
    comp.title = 'Character (changed)';
    await until(() => textOf('MT_Title') === 'Character (changed)', 'refilled title', 2000, 10);
    const heldAgain = !comp.hasAttribute('title');
    out.refill = { title: textOf('MT_Title'), heldAgain, pass: heldAgain };

    // 5. leave: hidden, titles back; after the grace the delay applies again
    leaveAll(comp);
    await until(() => !visible(), 'hidden after leaving', 2000, 10);
    const restored = comp.getAttribute('title') === 'Character (changed)' && optEl2.getAttribute('title') === 'Options Panel' && fc.hasAttribute('title');
    comp.title = 'Character';
    await sleep(TOOLTIP_DELAY_MS + 250);
    hoverEl(comp);
    await sleep(300);
    const hiddenAgainAt300 = !visible();
    await until(() => visible(), 'compass tooltip after delay', 3000, 20);
    out.leave = { restored, hiddenAgainAt300, pass: restored && hiddenAgainAt300 };

    // 6. bottom-right corner: pulled left, above the cursor
    const cornerP = { x: innerWidth - 4, y: innerHeight - 4 };
    hoverEl(comp, cornerP);
    await sleep(30);
    const fr = frameEl()!.getBoundingClientRect();
    const w6 = expectedAt(cornerP);
    out.corner = { right: Math.round(fr.right), bottom: Math.round(fr.bottom), at: { x: Number(frameEl()!.dataset.x), y: Number(frameEl()!.dataset.y) }, want: w6 };
    const c6 = out.corner as Record<string, unknown>;
    c6.pass = Math.round(fr.right) <= innerWidth + 1 && fr.bottom <= cornerP.y && Number(frameEl()!.dataset.x) === w6.x && Number(frameEl()!.dataset.y) === w6.y;
    leaveAll(comp);
    await until(() => !visible(), 'hidden at the end', 2000, 10);

    const parts = [out.delayed, out.ability, out.forceCombat, out.refill, out.leave, out.corner] as { pass: boolean }[];
    out.pass = parts.every((p) => p.pass);
  } catch (e) {
    out.pass = false;
    out.error = e instanceof Error ? e.message : String(e);
    const st2 = (window as unknown as { mxoUia?: { mouseText?: { state: { visible: boolean; shown: boolean; target: HTMLElement | null } } } }).mxoUia?.mouseText?.state;
    out.debug = { visible: st2?.visible, shown: st2?.shown, target: st2?.target?.dataset.name ?? null, frames: document.querySelectorAll('[data-mousetext="1"]').length };
  } finally {
    const any = q('[data-mt="1"]') ?? opt();
    if (any) leaveAll(any);
    if (steppedPane) for (let g = 0; g < 10 && paneNum() !== 1; g++) { q('[data-name="Button_ToolBar_Previous"]')?.click(); await sleep(40); }
    if (loadedHere.length) { try { await ab.unload(loadedHere); } catch { /* best effort */ } }
  }
  (window as unknown as { __mxoE2e?: unknown }).__mxoE2e = out;
  log('E2E mousetext: ' + JSON.stringify(out));
  return out;
}
