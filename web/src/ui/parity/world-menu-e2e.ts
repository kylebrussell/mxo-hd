/**
 * play.html?e2e=worldmenu: verifies the stock 7.6005 3D world right-click PopupMenu.uia (`client.dll 0x620a28a0` /
 * `0x620a2d80` / `0x6209a9c0`), Target window right-click, dead corpse `"Search"` (`80 c7 … 05 00` -> `81 19`),
 * static vendor `"Buy"` (`80 c8 … 02 00`), and player `"Send a /tell"` chat prefill.
 */
import type { ProxyClient } from '../../net/client';
import type { Hud } from '../index';
import type { PlayHooks } from '../../e2e/registry';
import { killableAtLevel, E2E_TARGET_LEVEL_GAP } from '../../game/e2e-targets';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(fn: () => T | Promise<T | null | undefined | false> | null | undefined | false, what: string, ms = 6000): Promise<T> {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(60);
  }
  throw new Error('timed out waiting for ' + what);
}

function opcodeOf(b: Uint8Array): number {
  return b.length >= 2 && b[0] >= 0x80 ? ((b[0] << 8) | b[1]) : (b[0] ?? 0);
}

export async function worldMenuE2e(o: {
  hud: Hud;
  client: ProxyClient;
  play: PlayHooks;
  log(s: string): void;
}): Promise<Record<string, unknown>> {
  const wm = o.play.worldMenu?.();
  if (!wm?.menu) return { pass: false, error: 'worldMenu hook unavailable' };
  const menu = wm.menu;
  const { hud, client } = o;
  const state = hud.state;
  const SAFE_SPOT: [number, number, number] = [16300, 495, 3300]; // > 1600u from Richland Agents (aggro range 1200u)
  const HOME_SPOT: [number, number, number] = [17020, 495, 2693];

  const out: Record<string, unknown> = {};
  const isLootOpen = () => {
    const el = document.querySelector<HTMLElement>('[data-layout="loot"]');
    return !!el && el.style.display !== 'none' && getComputedStyle(el).display !== 'none';
  };
  try {
    // Move out of [17620, 495, 3093] (5 m from Agent Wilson) immediately so no level-50 Agent aggros during the check
    wm.moveTo(SAFE_SPOT);
    // Wait for UIA skin so PopupMenu.uia and Target_Window are mounted
    await until(() => document.querySelector<HTMLElement>('[data-name="Target_Window"]'), 'UIA HUD Target_Window', 10000);
    await wm.tick(3);

    // ------------------------------------------------------------ 1. Living hostile NPC 3D right-click + Target_Window right-click
    const f0 = wm.feet() ?? SAFE_SPOT;
    const livePosOf = (view: number, fallback?: readonly number[] | null) => menu.entityPos(view) ?? state.entities.get(view)?.pos ?? fallback;
    const pickLivingNpc = () => [...state.entities.values()]
      // step 3 kills it: not one far above us (the level 79 Crusader here paid a jump to level 50, src/game/e2e-targets.ts)
      .filter((e) => e.kind === 'npc' && !e.isDead && (e.health ?? 1) > 0 && e.goid !== 6520 && killableAtLevel(e.level, state.self.level))
      .map((e) => ({ e, p: livePosOf(e.view, e.pos) }))
      .filter((x): x is { e: typeof x.e; p: readonly number[] } => !!x.p)
      .filter(({ p }) => {
        const d = Math.hypot(p[0] - f0[0], p[2] - f0[2]);
        return d >= 250 && d <= 2400;
      })
      .sort((a, b) => {
        const aAgent = /^Agent\b/i.test(a.e.name) ? 1 : 0;
        const bAgent = /^Agent\b/i.test(b.e.name) ? 1 : 0;
        if (aAgent !== bAgent) return aAgent - bAgent;
        return Math.hypot(a.p[0] - f0[0], a.p[2] - f0[2]) - Math.hypot(b.p[0] - f0[0], b.p[2] - f0[2]);
      })[0]?.e;
    const npc = await until(pickLivingNpc, `a living NPC up to level ${state.self.level + E2E_TARGET_LEVEL_GAP} within 250..2400u of WebRunner`, 8000);
    const frameNpc = async (yBias = 0) => {
      const p = livePosOf(npc.view, npc.pos);
      if (!p) return null;
      const cur = wm.feet() ?? SAFE_SPOT;
      const d = Math.hypot(p[0] - cur[0], p[2] - cur[2]);
      if (d < 220 || d > 2500) {
        const dx = d > 1 ? (cur[0] - p[0]) / d : 1;
        const dz = d > 1 ? (cur[2] - p[2]) / d : 0;
        wm.moveTo([p[0] + dx * 450, p[1], p[2] + dz * 450]);
      }
      wm.lookAt([p[0], p[1] + yBias, p[2]]);
      await wm.tick(2);
      return menu.projectEntity(npc.view);
    };
    const npcPt = await until(async () => frameNpc(0), `projected screen point for NPC ${npc.name}`, 5000);
    const ev1 = new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2, clientX: npcPt.x, clientY: npcPt.y,
    });
    wm.canvas.dispatchEvent(ev1);
    await until(() => menu.open && menu.target?.kind === 'npc' && menu.target.view === npc.view, 'PopupMenu.uia on living NPC 3D right-click', 4000);
    const liveItems = menu.items();
    const iconMoreEl = menu.window.view?.node('Popup_Icon_More')?.el;
    const iconMoreHidden = !iconMoreEl || iconMoreEl.classList.contains('uia-hidden') || getComputedStyle(iconMoreEl).display === 'none';
    const targetedOnRightClick = state.target === npc.view;
    // Escape closes it cleanly (dispatched on document.body as a real browser keypress) without clearing the target
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    await until(() => !menu.open, 'PopupMenu.uia close on Escape', 2000);
    const targetKeptAfterEsc = state.target === npc.view;
    out.livingNpc = {
      view: npc.view, name: npc.name,
      defaultPrevented: ev1.defaultPrevented,
      targetedOnRightClick,
      targetKeptAfterEsc,
      iconMoreHidden,
      items: liveItems.map((i) => ({ action: i.action, fourcc: i.fourcc, text: i.text })),
      closedByEsc: !menu.open,
      pass: ev1.defaultPrevented && targetedOnRightClick && targetKeptAfterEsc && iconMoreHidden && liveItems.some((i) => i.action === 'closeCombat' && i.text === 'Close Combat') && !menu.open,
    };

    // ------------------------------------------------------------ 2. Target_Window right-click opens the same stock PopupMenu.uia
    const targetBg = document.querySelector<HTMLElement>('[data-name="Target_Window"]')!;
    const tbRect = targetBg.getBoundingClientRect();
    const evT = new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2,
      clientX: tbRect.left + tbRect.width / 2, clientY: tbRect.top + tbRect.height / 2,
    });
    targetBg.dispatchEvent(evT);
    await until(() => menu.open && menu.target?.kind === 'npc' && menu.target.view === npc.view, 'PopupMenu.uia on Target_Window right-click', 4000);
    const targetItems = menu.items();
    menu.close();
    out.targetRightClick = {
      defaultPrevented: evT.defaultPrevented,
      items: targetItems.map((i) => ({ action: i.action, text: i.text })),
      pass: evT.defaultPrevented && targetItems.some((i) => i.action === 'closeCombat'),
    };

    // ------------------------------------------------------------ 3. Dead corpse right-click "Search" (80 c7 ... 05 00 -> 81 19)
    // Kill the targeted NPC via dev ?killtarget so SendNpcDies (07 01 ...) + NpcLoot drop run on the real server
    const rpcMarkKill = client.rpcs.length;
    client.chat(`?killtarget ${npc.view}`);
    await until(() => state.entities.get(npc.view)?.isDead === true, `NPC ${npc.view} IsDead=true after ?killtarget`, 8000);
    // Wait briefly for any auto-opened 81 19 loot window, then close it so we test reopening a closed corpse
    await until(() => client.rpcs.slice(rpcMarkKill).some((r) => r.src === 'self' && opcodeOf(r.bytes) === 0x8119), 'initial 81 19 loot window', 5000).catch(() => null);
    await sleep(350);
    const lootCloseBtn = () => document.querySelector<HTMLElement>('[data-layout="loot"] [data-name="Container_Button_Close"]');
    if (isLootOpen() && lootCloseBtn()) {
      lootCloseBtn()!.click();
      await until(() => !isLootOpen(), 'Container.uia closed before corpse Search', 3000);
      await sleep(300);
    }
    const corpsePt = await until(async () => frameNpc(-60), `projected screen point for corpse ${npc.name}`, 5000);
    const evCorpse = new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2, clientX: corpsePt.x, clientY: corpsePt.y,
    });
    wm.canvas.dispatchEvent(evCorpse);
    await until(() => menu.open && menu.target?.kind === 'npc' && menu.target.isDead, 'PopupMenu.uia on dead corpse 3D right-click', 4000);
    const corpseItems = menu.items();
    const rpcMarkSearch = client.rpcs.length;
    const clickedSearch = menu.clickAction('search');
    // Server answers 80 c7 <view> <spawn> 05 00 with 81 19 (reopening Container.uia)
    const got8119 = await until(
      () => client.rpcs.slice(rpcMarkSearch).some((r) => r.src === 'self' && opcodeOf(r.bytes) === 0x8119),
      '81 19 loot window reply to corpse Search',
      6000,
    );
    const lootReopened = await until(isLootOpen, 'Container.uia visible after corpse Search', 3000);
    // Clean up loot window
    lootCloseBtn()?.click();
    await until(() => !isLootOpen(), 'Container.uia cleanup close', 3000).catch(() => null);
    out.corpseSearch = {
      view: npc.view,
      isDeadSynced: state.entities.get(npc.view)?.isDead === true,
      items: corpseItems.map((i) => ({ action: i.action, text: i.text })),
      clickedSearch,
      got8119,
      lootReopened,
      pass: corpseItems.length === 1 && corpseItems[0].action === 'search' && corpseItems[0].text === 'Search' && clickedSearch && got8119 && lootReopened,
    };

    // ------------------------------------------------------------ 4. Static Vendor NPC 3D right-click -> "Buy" (80 c8 ... 02 00)
    const soc = o.play.social();
    let vendorPass = true;
    const vendorOut: Record<string, unknown> = { skipped: false };
    if (soc) {
      const fNow = wm.feet()!;
      const nearV = soc.vendors.near(fNow, 8000, 1500)[0] ?? soc.vendors.all()[0];
      if (nearV) {
        // Step directly beside the vendor (on the side away from any nearby Agent) so CanOpenVendor range passes safely.
        const dv = Math.hypot(nearV.pos[0] - fNow[0], nearV.pos[2] - fNow[2]);
        if (dv > 300) {
          const agents = [...state.entities.values()].filter((e) => e.kind === 'npc' && /^Agent\b/i.test(e.name) && e.pos);
          let dx = (fNow[0] - nearV.pos[0]) / (dv || 1);
          let dz = (fNow[2] - nearV.pos[2]) / (dv || 1);
          const nearA = agents.sort((a, b) => Math.hypot(a.pos![0] - nearV.pos[0], a.pos![2] - nearV.pos[2]) - Math.hypot(b.pos![0] - nearV.pos[0], b.pos![2] - nearV.pos[2]))[0];
          if (nearA) {
            const ad = Math.hypot(nearV.pos[0] - nearA.pos![0], nearV.pos[2] - nearA.pos![2]) || 1;
            dx = (nearV.pos[0] - nearA.pos![0]) / ad;
            dz = (nearV.pos[2] - nearA.pos![2]) / ad;
          }
          wm.moveTo([nearV.pos[0] + dx * 180, nearV.pos[1] + 95, nearV.pos[2] + dz * 180]);
          await sleep(350);
        }
        const vPt = await until(async () => {
          wm.lookAt([nearV.pos[0], nearV.pos[1] + 95, nearV.pos[2]]);
          await wm.tick(2);
          return menu.projectWorld(nearV.pos, 90);
        }, `projected screen point for vendor ${nearV.label}`, 5000);
        wm.canvas.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true, cancelable: true, button: 2, clientX: vPt.x, clientY: vPt.y,
        }));
        await until(() => menu.open && menu.target?.kind === 'vendor', 'PopupMenu.uia on vendor 3D right-click', 4000);
        const vItems = menu.items();
        const rpcMarkV = client.rpcs.length;
        const clickedBuy = menu.clickAction('buy');
        const vendorOpened = await until(
          () => soc.vendor.win?.isOpen || client.rpcs.slice(rpcMarkV).some((r) => r.src === 'self' && opcodeOf(r.bytes) === 0x810d),
          'Vendor.uia / 81 0d after Buy click',
          6000,
        );
        // Close vendor cleanly (clicking Vendor_Button_Close sends 81 10) and step back to safe spot
        const vClose = document.querySelector<HTMLElement>('[data-name="Vendor_Button_Close"]');
        if (vClose) vClose.click();
        if (soc.vendor.win?.isOpen) soc.vendor.win.show(false);
        wm.moveTo(SAFE_SPOT);
        Object.assign(vendorOut, {
          mxoId: '0x' + nearV.mxoId.toString(16),
          label: nearV.label,
          items: vItems.map((i) => ({ action: i.action, text: i.text })),
          clickedBuy,
          vendorOpened,
        });
        vendorPass = vItems.length === 1 && vItems[0].action === 'buy' && vItems[0].text === 'Buy' && clickedBuy && !!vendorOpened;
      } else {
        vendorOut.skipped = true;
      }
    }
    vendorOut.pass = vendorPass;
    out.vendorBuy = vendorOut;

    // ------------------------------------------------------------ 5. Player menu ("Details" / "Send a /tell" chat prefill)
    const peer = [...state.entities.values()].find((e) => e.kind === 'player');
    const peerTarget = {
      kind: 'player' as const,
      view: peer?.view ?? 999,
      spawn: peer?.spawn ?? 1,
      name: peer?.name ?? 'WebWatcher',
      isDead: false,
      pvp: false,
    };
    await menu.openForTarget(peerTarget, 320, 240);
    await until(() => menu.open && menu.target?.kind === 'player', 'PopupMenu.uia for player target', 3000);
    const peerItems = menu.items();
    const clickedTell = menu.clickAction('tell');
    const chatInput = document.querySelector<HTMLInputElement>('[data-name="Chat_Text_Input"] input');
    const prefilled = chatInput?.value ?? '';
    // [parity] #22 "/tell <name> " goes through the chat input's parse: the "Tell <name>>" prompt and an empty input
    const prompt = document.querySelector<HTMLElement>('[data-name="Chat_Text_Input"] .uia-prompt')?.dataset.prompt ?? null;
    if (chatInput) { chatInput.value = ''; chatInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); chatInput.blur(); }
    out.playerMenu = {
      name: peerTarget.name,
      items: peerItems.map((i) => ({ action: i.action, fourcc: i.fourcc, text: i.text })),
      clickedTell,
      prefilled,
      prompt,
      pass:
        peerItems.some((i) => i.action === 'details' && i.text === 'Details') &&
        peerItems.some((i) => i.action === 'tell' && i.text === 'Send a /tell') &&
        peerItems.some((i) => i.action === 'trade' && i.text === 'Trade') &&
        peerItems.some((i) => i.action === 'recruitMission' && i.text === 'Recruit to Mission') &&
        clickedTell &&
        prefilled === '' && prompt === `Tell ${peerTarget.name}>`,
    };

    out.pass = Boolean(
      (out.livingNpc as any)?.pass &&
      (out.targetRightClick as any)?.pass &&
      (out.corpseSearch as any)?.pass &&
      (out.vendorBuy as any)?.pass &&
      (out.playerMenu as any)?.pass,
    );
    o.log(`worldmenu e2e: ${out.pass ? 'PASS' : 'FAIL'} ${JSON.stringify(out)}`);
    return out;
  } finally {
    menu.close();
    wm.withdraw();
    wm.moveTo(HOME_SPOT);
  }
}
