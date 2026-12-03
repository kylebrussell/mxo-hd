/**
 * play.html?e2e=interlock: the stock close-combat window Interlock.uia (./interlock.ts; client.dll viewinterlock.cpp,
 * view 0x0e, OpenView 0x6219f1c7 / CloseView 0x621a090e, actions 0x620baba0).
 *
 * Checks at 1024x768, against the nearest non-Agent NPC:
 *  1. At rest the view is built but closed, and the web's HTML tactics bar is gone from the stock HUD.
 *  2. Stock cvars (CombatUINoTacticsBar 1, CombatUINoWWCode 1): Button_Force_Combat opens the view in interlock with none
 *     of its widgets drawn (no tactic bar, timer, VS card, queue) and no HTML bar; a withdraw (the Z/Q key's action)
 *     ends the fight and closes the view.
 *  3. HUD Options > Interlock tactics bar (CombatUINoTacticsBar 0): in interlock Speed, Power, Grab, Block, Withdraw and
 *     Button_Style are drawn, the backgrounds packed left of Interlock_StyleBG (0x620b9120), the ToolBar's Force
 *     Combat widgets hidden (0x62102ab0); Power sends the tactic (0x620ba5a0); Interlock_StylePicker toggles
 *     CombatPicker.uia in Close Combat mode under it (0x620b77f0); Withdraw (CbWd 0x620baa00) ends the fight, closes the
 *     view and brings the ToolBar's widgets back.
 */
import type { Hud } from '../index';
import type { CombatMount } from '../../combat/mount';
import type { EntityStore } from '../../game/entities';
import { Tactic } from '../../net/combat';
import { hudPrefs } from '../prefs';
import { TOOLBAR_HIDDEN_WITH_TACTICS_BAR } from './interlock';

export interface InterlockE2eOptions { hud: Hud; log(s: string): void }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = <T extends HTMLElement = HTMLElement>(s: string, root: ParentNode = document) => root.querySelector<T>(s);
const drawn = (e: Element | null | undefined): boolean => {
  if (!e) return false;
  for (let el: Element | null = e; el; el = el.parentElement) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
  }
  return (e as HTMLElement).getClientRects().length > 0;
};
async function until<T>(f: () => T | null | undefined | false, ms: number, step = 150): Promise<T | undefined> {
  const end = performance.now() + ms;
  for (;;) { const v = f(); if (v) return v; if (performance.now() > end) return undefined; await sleep(step); }
}
const TOO_STRONG = /^Agent /;
const view = () => q('.uia-view[data-layout="interlock"]');
const node = (name: string) => { const v = view(); return v ? q(`[data-name="${name}"]`, v) : null; };
const rect = (e: Element | null) => { const r = e?.getBoundingClientRect(); return r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null; };

export async function interlockE2e(o: InterlockE2eOptions) {
  const out: Record<string, unknown> = {};
  const problems: string[] = [];
  const mp = (window as any).mxoPlay as {
    combat?: CombatMount;
    state?: { net?: { feet?: [number, number, number] }; world?: EntityStore };
    walkTo?: (x: number, z: number) => Promise<unknown>;
  } | undefined;
  const prefs = hudPrefs();
  const used = new Set<number>();
  /** Targets the nearest non-Agent NPC and clicks Button_Force_Combat until a fight starts. */
  async function engage(): Promise<boolean> {
    const combat = mp!.combat!, world = mp!.state!.world!;
    for (let i = 0; i < 3; i++) {
      const f = mp!.state!.net!.feet!;
      const cand = [...world.entities.values()]
        .filter((e) => e.kind === 'npc' && e.pos && !e.dead && !used.has(e.view) && !TOO_STRONG.test(e.name ?? '')
          && Math.abs(e.pos[1] - f[1]) < 200 && (o.hud.state.entities.get(e.view)?.health ?? 1) > 0)
        .map((e) => ({ e, d: Math.hypot(e.pos![0] - f[0], e.pos![2] - f[2]) }))
        .sort((a, b) => a.d - b.d)[0];
      if (!cand) return false;
      used.add(cand.e.view);
      if (cand.d > 220 && mp!.walkTo) {
        const p = cand.e.pos!;
        await mp!.walkTo(p[0] + (f[0] - p[0]) / cand.d * 200, p[2] + (f[2] - p[2]) / cand.d * 200);
      }
      combat.act.target(cand.e.view);
      await sleep(300);
      q('[data-name="Button_Force_Combat"]')?.click();
      if (await until(() => combat.ui.inCombat && view()?.dataset.open === '1', 8000, 150)) return true;
    }
    return false;
  }
  const ended = async () => !!await until(() => !mp!.combat!.ui.inCombat && view()?.dataset.open !== '1', 45000, 200);
  try {
    const ready = await until(() => view() && q('[data-name="Button_Force_Combat"]') && mp?.combat && mp.state?.world, 30000, 200);
    if (!ready) throw new Error('timed out waiting for Interlock.uia, ToolBar.uia and the combat mount');
    prefs.set({ combatTacticsBar: false });
    await until(() => view()?.dataset.tacticsBar === '0', 10000, 100);
    o.hud.send.target(null);
    await sleep(300);

    // 1. at rest
    out.atRest = { built: !!view(), open: view()?.dataset.open === '1', drawn: drawn(view()), htmlBar: drawn(q('.mxo-cp.cbar')) };
    if (!view() || drawn(view())) problems.push('at rest: Interlock.uia not built, or drawn');
    if (drawn(q('.mxo-cp.cbar'))) problems.push('at rest: HTML tactics bar drawn');

    // 2. stock cvars
    const started1 = await engage();
    const widgets = ['Interlock_Speed_Button', 'Interlock_Power_Button', 'Interlock_Grab_Button', 'Interlock_Block_Button',
      'Interlock_Button_Withdraw', 'Interlock_StyleBG', 'Interlock_Progress_Timer', 'Interlock_Text_VsCard', 'Interlock_Next_Slot',
      'PlayerQueueClamp', 'TargetQueueClamp', 'Interlock_Normal_Speed', 'Interlock_PassiveBlock_Button'];
    const stock: Record<string, unknown> = { started: started1 };
    if (started1) {
      await sleep(300);
      stock.open = view()?.dataset.open === '1';
      stock.drawnWidgets = widgets.filter((n) => drawn(node(n)));
      stock.htmlBar = drawn(q('.mxo-cp.cbar'));
      stock.forceCombatDrawn = drawn(q('[data-name="Button_Force_Combat"]'));
      if (!stock.open) problems.push('stock: view not open in interlock');
      if ((stock.drawnWidgets as string[]).length) problems.push('stock: widgets drawn ' + (stock.drawnWidgets as string[]).join(','));
      if (stock.htmlBar) problems.push('stock: HTML tactics bar drawn in interlock');
      if (!stock.forceCombatDrawn) problems.push('stock: ToolBar Button_Force_Combat hidden');
      mp!.combat!.act.withdraw();
      stock.ended = await ended();
      if (!stock.ended) problems.push('stock: withdraw did not end the fight and close the view');
    } else problems.push('stock: no fight started');
    out.stock = stock;

    // 3. CombatUINoTacticsBar 0
    prefs.set({ combatTacticsBar: true });
    const rebuilt = await until(() => view()?.dataset.tacticsBar === '1', 15000, 100);
    if (!rebuilt) problems.push('tactics bar: HUD not rebuilt with the option');
    await sleep(500);
    const started2 = rebuilt ? await engage() : false;
    const bar: Record<string, unknown> = { started: started2 };
    if (started2) {
      await sleep(400);
      const shown = ['Interlock_Speed_Button', 'Interlock_Power_Button', 'Interlock_Grab_Button', 'Interlock_Block_Button',
        'Interlock_Button_Withdraw', 'Interlock_Button_Style', 'Interlock_StylePicker'];
      bar.missing = shown.filter((n) => !drawn(node(n)));
      bar.stillHidden = ['Interlock_Progress_Timer', 'Interlock_Text_VsCard', 'Interlock_Next_Slot', 'Interlock_Normal_Speed'].filter((n) => drawn(node(n)));
      const bgs = ['Interlock_SpeedBG_Button', 'Interlock_PowerBG_Button', 'Interlock_GrabBG_Button', 'Interlock_BlockBG_Button', 'Interlock_StyleBG'].map((n) => rect(node(n)));
      bar.bgs = bgs;
      const packed = bgs.every((r) => !!r) && bgs.slice(0, 4).every((r, i) => Math.abs(r!.x + r!.w - bgs[i + 1]!.x) <= 1 && Math.abs(r!.y - bgs[4]!.y) <= 1);
      bar.packed = packed;
      bar.toolbarDrawn = TOOLBAR_HIDDEN_WITH_TACTICS_BAR.filter((n) => drawn(q(`.uia-view[data-layout="toolbar"] [data-name="${n}"]`)));
      bar.styleIcon = !!node('Interlock_Button_Style')?.style.backgroundImage;
      if ((bar.missing as string[]).length) problems.push('tactics bar: not drawn ' + (bar.missing as string[]).join(','));
      if ((bar.stillHidden as string[]).length) problems.push('tactics bar: drawn but should stay hidden ' + (bar.stillHidden as string[]).join(','));
      if (!packed) problems.push('tactics bar: backgrounds not packed left of Interlock_StyleBG');
      if ((bar.toolbarDrawn as string[]).length) problems.push('tactics bar: ToolBar widgets still drawn ' + (bar.toolbarDrawn as string[]).join(','));
      if (!bar.styleIcon) problems.push('tactics bar: Button_Style has no style icon');
      if (drawn(q('.mxo-cp.cbar'))) problems.push('tactics bar: HTML tactics bar drawn');
      // Power (ITPo)
      node('Interlock_Power_Button')!.click();
      bar.powerSet = !!await until(() => mp!.combat!.ui.tactic === Tactic.Power && view()?.dataset.tactic === 'Interlock_Power_Button', 3000, 100);
      if (!bar.powerSet) problems.push('tactics bar: Power did not set the tactic');
      // the style picker (ISPi)
      const sp = node('Interlock_StylePicker')!;
      sp.click();
      const picker = await until(() => { const p = q('.uia-view[data-layout="combatPicker"]'); return drawn(p) ? p : null; }, 3000, 100);
      const pr = rect(picker ?? null), br = rect(sp);
      bar.picker = { open: !!picker, mode: picker?.dataset.mode, at: pr, under: br };
      if (!picker || picker.dataset.mode !== 'closeCombat') problems.push('tactics bar: StylePicker did not open the Close Combat picker');
      else if (pr && br && (Math.abs(pr.x - br.x) > 2 || Math.abs(pr.y - (br.y + br.h)) > 2)) problems.push('tactics bar: picker not anchored under Interlock_StylePicker');
      sp.click();
      bar.pickerClosed = !!await until(() => !drawn(q('.uia-view[data-layout="combatPicker"]')), 3000, 100);
      if (!bar.pickerClosed) problems.push('tactics bar: second StylePicker click did not close the picker');
      // Withdraw (CbWd)
      node('Interlock_Button_Withdraw')!.click();
      bar.withdrawing = !!await until(() => mp!.combat!.withdrawing, 2000, 50);
      bar.ended = await ended();
      await sleep(400);
      bar.toolbarBack = TOOLBAR_HIDDEN_WITH_TACTICS_BAR.filter((n) => n === 'Button_Force_Combat').every((n) => drawn(q(`.uia-view[data-layout="toolbar"] [data-name="${n}"]`)));
      if (!bar.withdrawing) problems.push('tactics bar: Withdraw did not ask to withdraw');
      if (!bar.ended) problems.push('tactics bar: the fight did not end / the view did not close');
      if (!bar.toolbarBack) problems.push('tactics bar: ToolBar Button_Force_Combat not back after the fight');
    } else if (rebuilt) problems.push('tactics bar: no fight started');
    out.bar = bar;
  } catch (e) {
    problems.push((e as Error).message);
  } finally {
    try {
      if (mp?.combat?.ui.inCombat) mp.combat.act.withdraw();
      prefs.set({ combatTacticsBar: false });
      o.hud.send.target(null);
    } catch { /* ignore cleanup errors */ }
  }
  out.problems = problems;
  out.pass = problems.length === 0;
  o.log(`interlock e2e: ${JSON.stringify(out)}`);
  return out;
}
