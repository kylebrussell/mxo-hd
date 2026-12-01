/**
 * play.html?e2e=parity&steps=hardline: the stock hardline windows (./hardline-window.ts) against a disposable server.
 * Every action is a click on the stock widgets:
 *   1. Stand at this district's nearest hardline and use its booth: PopupMenu.uia lists Marketplace, Loading Area,
 *      Hardlines, Upload, Abilities, Exit in the client's own strings.
 *   2. Hardlines: InGame_HardlineSelection.uia shows the booth's hardline and the three cities. Teleport with the
 *      hardline we stand at selected: "You are already at that hardline." and the window stays.
 *   3. Pick a hardline in another city (Richland: Downtown's South Vauxton (Central) 7; else Richland's Mara Central
 *      152), Teleport: 81 8e → 81 07 → we arrive at that city's hardline.
 *   4. Its booth's Loading Area: the stock MessageBox ("Loading Area", "Do you wish to re-enter the Loading Area?"),
 *      Yes (80 fc 01) → the Loading Area: LoadingArea_HardlineSelection.uia with its tabs; pick the first hardline and
 *      "Jack into the Matrix" (80 ff): back where the step began, so it reruns on one database.
 */
import type { ProxyClient } from '../../net/client';
import type { Hud } from '../index';
import { BOOTH_MENU, exitPromptText, type V3 } from './hardline-model';
import type { HardlineWindows } from './hardline-window';

export interface HardlineE2eHooks {
  ui(): HardlineWindows | undefined;
  /** Stands at this district's nearest hardline and uses its booth (E): the booth menu opens. */
  useBooth(): Promise<{ logical: number; hardline: number; name: string } | null>;
  /** The session phase: world, changing, loading, loadingArea … (src/game/session.ts). */
  phase(): string;
  district(): number | null;
  feet(): V3 | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 15000, every = 100): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(every);
  }
}
const click = (el: Element | null | undefined, what: string) => { if (!el) throw new Error('no widget ' + what); el.dispatchEvent(new MouseEvent('click', { bubbles: true })); };

export async function hardlineE2e(h: HardlineE2eHooks, hud: Hud, client: ProxyClient, log: (s: string) => void): Promise<Record<string, unknown>> {
  const r: Record<string, unknown> = {};
  const st = hud.state, str = (id: number) => hud.data.str(id);
  const ui = () => { const u = h.ui(); if (!u) throw new Error('no hardline windows (no HUD)'); return u; };
  const serverAfter = (t: number, a: number, b: number) => client.rpcs.some((x) => x.src === 'self' && x.at >= t && x.bytes[0] === a && x.bytes[1] === b);
  const treeRow = (w: 'inGame' | 'la', logical: number, hardline?: number) => {
    const win = w === 'inGame' ? ui().inGame : ui().la;
    const tree = win?.view.node('Hardline_TreeList')?.el;
    return tree?.querySelector<HTMLElement>(hardline === undefined ? `.hl-row-district[data-logical="${logical}"]` : `.hl-row-hardline[data-logical="${logical}"][data-hardline="${hardline}"]`) ?? null;
  };
  /** Clicks a hardline in a tree, opening its city first when it is folded. */
  const pick = async (w: 'inGame' | 'la', logical: number, hardline: number) => {
    if (!treeRow(w, logical, hardline)) click(await until(() => treeRow(w, logical), `the city ${logical} in the tree`), `city ${logical}`);
    click(await until(() => treeRow(w, logical, hardline), `hardline ${logical}/${hardline} in the tree`), `hardline ${hardline}`);
    await until(() => ui().model.selected?.logical === logical && ui().model.selected?.hardline === hardline, `hardline ${hardline} selected`, 2000);
  };
  const arrived = async (logical: number, pos: V3 | undefined, t: number, what: string) => {
    await until(() => serverAfter(t, 0x81, 0x07), `the world reset (81 07) after ${what}`, 15000);
    await until(() => h.phase() === 'world' && h.district() === logical && h.feet(), `city ${logical} after ${what}`, 90000, 250);
    await sleep(1500);
    const f = h.feet()!;
    return { district: h.district(), off: pos ? Math.round(Math.hypot(f[0] - pos[0], f[2] - pos[2])) : null };
  };

  // 1. The booth menu.
  if (h.phase() !== 'world') throw new Error(`not in a world (${h.phase()})`);
  const b0 = await h.useBooth();
  if (!b0) throw new Error('no hardline booth near the nearest hardline');
  await until(() => ui().showing.menu, 'the booth menu (PopupMenu.uia)', 5000);
  const rows = ui().menuRows();
  const want = BOOTH_MENU.map((m) => str(m.str) ?? m.fallback);
  r.booth = { logical: b0.logical, hardline: b0.hardline, name: b0.name, menu: rows.map((x) => x.text) };
  const menuOk = rows.length === want.length && rows.every((x, i) => x.text === want[i] && x.action === BOOTH_MENU[i].action);

  // 2. Hardlines: the stock selection window; Teleport where we stand is refused by the client.
  click(ui().menuRow('hardlines'), 'Hardlines');
  await until(() => ui().showing.inGame && !ui().showing.menu, 'InGame_HardlineSelection.uia', 10000);
  const iv = ui().inGame!.view;
  const cities = [...(iv.node('Hardline_TreeList')?.el.querySelectorAll<HTMLElement>('.hl-row-district') ?? [])].map((e) => e.textContent?.trim());
  await pick('inGame', b0.logical, b0.hardline);
  let t = performance.now();
  click(iv.node('teleport')?.el, 'Teleport');
  const refused = await until(() => st.chat.find((c) => c.at >= t && c.line.kind === 'system' && /already at that hardline/.test(c.line.text))?.line.text, '"You are already at that hardline."', 3000);
  await sleep(300);
  r.selection = { label: iv.node('Hardline_Label_Hardline')?.el.textContent?.trim(), cities, refused, stillOpen: ui().showing.inGame, desc: iv.node('CS_Common_Text_Desc')?.el.textContent?.trim().slice(0, 40), mapDots: ui().dots().length };

  // 3. Another city's hardline: Teleport (81 8e).
  const to = b0.logical === 1 ? { logical: 2, hardline: 7 } : { logical: 1, hardline: 152 };
  await pick('inGame', to.logical, to.hardline);
  const toEntry = ui().model.entry({ logical: to.logical, hardline: to.hardline });
  t = performance.now();
  click(iv.node('teleport')?.el, 'Teleport');
  const closedOnTeleport = !ui().showing.inGame;
  r.teleport = { to: `${to.logical}/${to.hardline} ${toEntry?.name ?? ''}`, closedOnTeleport, ...(await arrived(to.logical, toEntry?.pos, t, 'Teleport')) };

  // 4. Back through the Loading Area: the booth's Loading Area, the stock prompt, the Loading Area's own windows.
  const b1 = await h.useBooth();
  if (!b1) throw new Error('no booth at the arrival hardline');
  await until(() => ui().showing.menu, 'the booth menu at the arrival', 5000);
  click(ui().menuRow('loadingArea'), 'Loading Area');
  const prompt = await until(() => ui().prompt?.isOpen && ui().prompt, 'the exit prompt (80 fb, MessageBox.uia)', 10000);
  const expect = exitPromptText(true, str);
  const promptText = { title: prompt.view.node('MB_Title')?.el.textContent?.trim(), text: prompt.view.node('MB_Text')?.el.textContent?.trim() };
  t = performance.now();
  click(prompt.view.node('MB_Button_Yes')?.el, 'Yes');
  await until(() => h.phase() === 'loadingArea' || (h.phase() === 'loading' && serverAfter(t, 0x81, 0x07)), 'the Loading Area (80 fc 01 → 81 07, 06)', 60000, 250);
  await until(() => ui().showing.loadingArea, 'LoadingArea_HardlineSelection.uia', 30000, 250);
  const la = ui().la!.view, enter = ui().laEnter!.view;
  const laInfo = { tabs: !!ui().laTabs?.isOpen, preselected: ui().model.selected ? `${ui().model.selected!.logical}/${ui().model.selected!.hardline}` : null };
  await pick('la', b0.logical, b0.hardline);
  const fromEntry = ui().model.entry({ logical: b0.logical, hardline: b0.hardline });
  r.loadingArea = { ...laInfo, prompt: promptText, label: la.node('Hardline_Label_Hardline')?.el.textContent?.trim(), enterEnabled: !enter.node('CS_Common_Button_Enter')?.el.classList.contains('off') };
  t = performance.now();
  click(enter.node('CS_Common_Button_Enter')?.el, 'Jack into the Matrix');
  r.back = await arrived(b0.logical, fromEntry?.pos, t, 'Jack into the Matrix');
  log(`hardline e2e: ${JSON.stringify(r)}`);

  const sel = r.selection as any, tp = r.teleport as any, lr = r.loadingArea as any, back = r.back as any;
  const pass = menuOk && sel.label === b0.name && sel.cities.length === 3 && sel.stillOpen && tp.closedOnTeleport && tp.district === to.logical && (tp.off ?? 0) < 1500
    && lr.prompt.title === expect.title && lr.prompt.text === expect.text && lr.tabs && lr.enterEnabled && back.district === b0.logical && (back.off ?? 0) < 1500;
  return { pass, menuOk, ...r };
}
