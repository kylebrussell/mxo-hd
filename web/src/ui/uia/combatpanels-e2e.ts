/**
 * play.html?e2e=combatpanels: stock HUD lifecycle for combat-actions & combat-log + ToolBar.uia combat buttons
 * (./combat-panels.ts; client.dll viewinterlock 0x0e OpenView 0x6219f1c7 / CloseView 0x621a090e, Button_Force_Combat
 * 0x62103680, Button_Free_Fire 0x62103570, Chat_SystemList_Anchor 0x6206b1e0).
 *
 * Checks at 1024x768:
 *  1. At rest: neither panel-combat-actions (.cbar) nor panel-combat-log (.clog) is mounted or drawn, and System chat
 *     has no raw `Buff on: ability` debug lines.
 *  2. Clicking ToolBar.uia's Button_Force_Combat and Button_Free_Fire with no target routes the refusal lines into
 *     Chat_SystemList_Anchor.
 *  3. Approaching a nearby non-Agent NPC and clicking Button_Force_Combat enters live interlock: Interlock.uia (view
 *     0x0e) opens in its place and panel-combat-actions (the web's old HTML tactics bar) stays unmounted, as does
 *     panel-combat-log (./interlock.ts; ?e2e=interlock covers the window itself).
 *  4. A withdraw (the Withdraw key's action) exits interlock cleanly and closes Interlock.uia again.
 */
import type { Hud } from '../index';
import type { CombatMount } from '../../combat/mount';
import type { EntityStore } from '../../game/entities';

export interface CombatPanelsE2eOptions { hud: Hud; log(s: string): void }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const drawn = (e: Element | null) => !!e && (e as HTMLElement).getClientRects().length > 0
  && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden';
async function until<T>(f: () => T | null | undefined | false, ms: number, step = 150): Promise<T | undefined> {
  const end = performance.now() + ms;
  for (;;) { const v = f(); if (v) return v; if (performance.now() > end) return undefined; await sleep(step); }
}

const TOO_STRONG = /^Agent /;

export async function combatPanelsE2e(o: CombatPanelsE2eOptions) {
  const out: Record<string, unknown> = {};
  const mp = (window as any).mxoPlay as {
    combat?: CombatMount;
    state?: { net?: { feet?: [number, number, number] }; world?: EntityStore };
    walkTo?: (x: number, z: number) => Promise<unknown>;
  } | undefined;
  try {
    const ready = await until(
      () => q('[data-name="Button_Force_Combat"]') && q('[data-name="Button_Free_Fire"]')
        && q('[data-name="Chat_SystemList_Anchor"]') && mp?.combat,
      30000, 200,
    );
    if (!ready) throw new Error('timed out waiting for ToolBar combat buttons, Chat system pane, and combat mount');
    const combat = mp!.combat!;
    const world = mp!.state!.world!;
    o.hud.send.target(null);
    await sleep(400);

    // 1. At rest (out of interlock): no combat-actions scrollbar above compass, no floating Combat log window.
    const sysText = () => q('[data-name="Chat_SystemList_Anchor"]')?.textContent ?? '';
    out.atRest = {
      actionsPanelMounted: !!q('[data-name="Panel_combat-actions"]'),
      actionsDrawn: drawn(q('.mxo-cp.cbar')),
      logPanelMounted: !!q('[data-name="Panel_combat-log"]'),
      logDrawn: drawn(q('.mxo-cp.clog')),
      buffDebugInSystemChat: /Buff on: ability \d+/.test(sysText()),
    };

    // 2. ToolBar.uia Button_Force_Combat & Button_Free_Fire wired -> lines route to Chat_SystemList_Anchor.
    q('[data-name="Button_Force_Combat"]')!.click();
    const engageRouted = !!await until(() => sysText().includes('No target: click a character or press Tab.'), 3000, 100);
    q('[data-name="Button_Free_Fire"]')!.click();
    const fireRouted = !!await until(() => sysText().includes('No target to fire at.'), 3000, 100);
    out.toolbarClicks = { engageRouted, fireRouted };

    // 3. Enter live interlock via Button_Force_Combat on the nearest non-Agent NPC.
    const tried: unknown[] = [];
    const used = new Set<number>();
    let started = false;
    for (let i = 0; i < 3 && !started; i++) {
      const f = mp!.state!.net!.feet!;
      const cand = [...world.entities.values()]
        .filter((e) => e.kind === 'npc' && e.pos && !e.dead && !used.has(e.view) && !TOO_STRONG.test(e.name ?? '')
          && Math.abs(e.pos[1] - f[1]) < 200 && (o.hud.state.entities.get(e.view)?.health ?? 1) > 0)
        .map((e) => ({ e, d: Math.hypot(e.pos![0] - f[0], e.pos![2] - f[2]) }))
        .sort((a, b) => a.d - b.d)[0];
      if (!cand) break;
      used.add(cand.e.view);
      if (cand.d > 220 && mp!.walkTo) {
        const p = cand.e.pos!;
        await mp!.walkTo(p[0] + (f[0] - p[0]) / cand.d * 200, p[2] + (f[2] - p[2]) / cand.d * 200);
      }
      combat.act.target(cand.e.view);
      await sleep(300);
      q('[data-name="Button_Force_Combat"]')!.click();
      started = !!await until(() => combat.ui.inCombat && q('.uia-view[data-layout="interlock"]')?.dataset.open === '1', 8000, 150);
      tried.push({ view: cand.e.view, name: cand.e.name, d: Math.round(cand.d), started });
    }

    let inInterlock: Record<string, unknown> = { started, tried };
    if (started) {
      await sleep(200);
      inInterlock = {
        started: true,
        tried,
        interlockOpen: q('.uia-view[data-layout="interlock"]')?.dataset.open === '1',
        actionsPanelMounted: !!q('[data-name="Panel_combat-actions"]'),
        actionsDrawn: drawn(q('.mxo-cp.cbar')),
        logStillUnmounted: !q('[data-name="Panel_combat-log"]') && !drawn(q('.mxo-cp.clog')),
      };

      // 4. Withdraw (the key's action) and verify Interlock.uia closes on combatEnd.
      combat.act.withdraw();
      const ended = !!await until(() => !combat.ui.inCombat && q('.uia-view[data-layout="interlock"]')?.dataset.open !== '1', 45000, 200);
      out.afterExit = {
        ended,
        actionsPanelMounted: !!q('[data-name="Panel_combat-actions"]'),
        actionsDrawn: drawn(q('.mxo-cp.cbar')),
        logPanelMounted: !!q('[data-name="Panel_combat-log"]'),
      };
    }
    out.inInterlock = inInterlock;

    const rest = out.atRest as Record<string, boolean>;
    const exit = (out.afterExit ?? {}) as Record<string, boolean>;
    out.pass = !rest.actionsPanelMounted && !rest.actionsDrawn && !rest.logPanelMounted && !rest.logDrawn
      && !rest.buffDebugInSystemChat
      && engageRouted && fireRouted
      && inInterlock.started === true && inInterlock.interlockOpen === true
      && inInterlock.actionsPanelMounted === false && inInterlock.actionsDrawn === false
      && inInterlock.logStillUnmounted === true
      && exit.ended === true && !exit.actionsPanelMounted && !exit.actionsDrawn && !exit.logPanelMounted;
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message });
  } finally {
    try {
      if (mp?.combat?.ui.inCombat) mp.combat.act.withdraw();
      o.hud.send.target(null);
    } catch { /* ignore cleanup errors */ }
  }
  o.log(`combatpanels e2e: ${JSON.stringify(out)}`);
  return out;
}
