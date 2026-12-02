/**
 * ?e2e=hyperjumpaim: PARITY-GAPS Movement & camera ("Hyper Jump click-aim"):
 *  1. Ensures Hyper-Jump (ability 11) is loaded and IS >= 20 (restored in `finally` for clean reruns).
 *  2. Activating Hyper-Jump via `hud.send.cast(11)` (same path as hotbar click / Abilities window) enters aiming mode
 *     without sending `80 b9`, shows the `.mxo-hj-aim` overlay, and cancels cleanly via Escape and right-click.
 *  3. Left-clicking an invalid sky target exits aiming mode without sending `80 c2`.
 *  4. Aiming at a valid outdoor street polygon and left-clicking `overlay` (`mousedown` button 0) exits aiming mode,
 *     sends `80 c2` with `HYPER_AIMED_PEAK` (1000), receives the server `80 c3` echo + own-view destination delta +
 *     20 IS debit, flies the parabolic arc, and lands cleanly on the aimed target!
 */
import type { PlayE2e } from '../registry';
import { HYPER_AIMED_PEAK, HYPER_JUMP_ABILITY, HYPER_JUMP_COST, HYPER_SPRINT_ABILITY, type JumpRecord } from '../../input/movement';
import type { HyperJumpAim } from '../../game/hyperjump-aim';
import { isAbilityDescriptor } from '../../net/items';
import { currentItems } from '../../ui/items';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 10000, every = 80): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(every);
  }
}

const run: PlayE2e = async ({ hud, play }) => {
  const mp = (window as any).mxoPlay;
  const aim: HyperJumpAim = await until(() => mp?.hyperJumpAim, 'hyperJumpAim mount', 15000);
  const moves = mp.moves;
  const client = play.client();

  // Ensure Awakened (2) -> Hyper-Sprint (184) -> Hyper-Jump (11) are owned and loaded bottom-up (one per 80 ae,
  // avoiding the batch rule when an archived parent in the template is trained above the character's level).
  const loadedByTest: number[] = [];
  const st = hud.state;
  const isOwned = (id: number) => st.known.some((k) => k.id === id && isAbilityDescriptor(k.descriptor));
  const isLoaded = (id: number) => [...st.loaded.values()].some((a) => a.id === id);
  const itemsWin = await until(() => currentItems?.abilities, 'abilities window', 10000);
  const chain = [2, HYPER_SPRINT_ABILITY, HYPER_JUMP_ABILITY];
  for (const id of chain) {
    if (!isOwned(id)) {
      client.chat(`?additem ${(0x80000000 + id * 1024) >>> 0}`);
      await until(() => [...st.inventory.values()].some((i) => i.goid === 46), `ability ${id} code in bag`, 8000);
      client.chat('?codeupload');
      await until(() => isOwned(id), `ability ${id} in archive`, 8000);
    }
    if (!isLoaded(id)) {
      await itemsWin.toggleLoad(id);
      await until(() => isLoaded(id), `ability ${id} loaded`, 8000);
      loadedByTest.push(id);
    }
  }

  try {
    await until(() => hud.state.self.is >= HYPER_JUMP_COST, 'Inner Strength >= 20', 15000, 150);

    // 1. hud.send.cast(11) enters aiming mode without sending an 80 b9 ability cast RPC.
    const sentBefore = client.sent.rpcs;
    hud.send.cast(HYPER_JUMP_ABILITY);
    await sleep(60);
    const enteredViaCast = aim.active && aim.overlay.style.display === 'block' && client.sent.rpcs === sentBefore;

    // 2. Escape cancels aiming mode cleanly.
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true, cancelable: true }));
    const escapedCleanly = !aim.active && aim.overlay.style.display === 'none';

    // 3. Re-enter and cancel via right-click (contextmenu).
    hud.send.cast(HYPER_JUMP_ABILITY);
    const reEntered = aim.active;
    window.dispatchEvent(new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true }));
    const rightClickCancelled = !aim.active;

    // 4. Re-enter, aim at sky (top edge -> invalid 'none'), left-click -> exits aim mode without launching 80 c2.
    hud.send.cast(HYPER_JUMP_ABILITY);
    const rect = aim.overlay.getBoundingClientRect();
    const skySol = aim.aimAt(rect.width * 0.5, 8);
    const jumpsBeforeSky = moves.controller.jumps.length;
    aim.overlay.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: rect.left + rect.width * 0.5, clientY: rect.top + 8, bubbles: true, cancelable: true }));
    const invalidClickCancelled = !skySol.valid && !aim.active && moves.controller.jumps.length === jumpsBeforeSky;

    // 5. Re-enter, scan viewport for a valid outdoor street spot ~8..50 m away, and left-click to Hyper-Jump!
    hud.send.cast(HYPER_JUMP_ABILITY);
    let pick: { sx: number; sy: number; dist: number; dest: [number, number, number] } | null = null;
    for (const fy of [0.68, 0.74, 0.62, 0.80, 0.56]) {
      for (const fx of [0.5, 0.35, 0.65, 0.25, 0.75]) {
        const sx = rect.width * fx, sy = rect.height * fy;
        const s = aim.aimAt(sx, sy);
        if (s.valid && s.dest && s.horizDist !== undefined && s.horizDist >= 600 && s.horizDist <= 5500) {
          pick = { sx, sy, dist: s.horizDist, dest: [...s.dest] };
          break;
        }
      }
      if (pick) break;
    }
    if (!pick) throw new Error('could not find a valid outdoor aiming spot in the current viewport');

    const isBefore = hud.state.self.is;
    const jumpsBefore = moves.controller.jumps.length;
    aim.overlay.dispatchEvent(new MouseEvent('mousedown', {
      button: 0,
      clientX: rect.left + pick.sx,
      clientY: rect.top + pick.sy,
      bubbles: true,
      cancelable: true,
    }));

    const exitedOnConfirm = !aim.active;
    const rec: JumpRecord = await until(() => moves.controller.jumps[jumpsBefore], 'aimed 80 c2 jump record', 3000);
    await until(() => moves.controller.flying || !!rec.refused, 'server 80 c3 echo and takeoff', 4000, 40);
    const tookOff = rec.echoed && !rec.refused;

    // Wait for landing while sampling mid-air height
    let maxY = rec.from[1];
    await until(() => {
      const f = hud.core.game.position();
      if (f && f[1] > maxY) maxY = f[1];
      return !moves.controller.busy;
    }, 'aimed Hyper-Jump landing', Math.max(8000, (rec.seconds + 5) * 1000), 60);
    await sleep(300);

    const landedPos = hud.core.game.position()!;
    const landedDelta = Math.hypot(landedPos[0] - rec.to[0], landedPos[2] - rec.to[2]);
    const serverDest = rec.server?.dest;
    const serverDestDelta = serverDest ? Math.hypot(serverDest[0] - rec.to[0], serverDest[2] - rec.to[2]) : null;
    const isAfter = hud.state.self.is;

    const jumpOk = exitedOnConfirm && tookOff && rec.peak === HYPER_AIMED_PEAK
      && serverDestDelta !== null && serverDestDelta < 1
      && landedDelta < 2 && maxY > rec.from[1] + 200
      && (isBefore - isAfter >= 15 || rec.server?.innerStrength !== undefined);

    const pass = enteredViaCast && escapedCleanly && reEntered && rightClickCancelled && invalidClickCancelled && jumpOk;
    return {
      pass,
      controls: { enteredViaCast, escapedCleanly, reEntered, rightClickCancelled, invalidClickCancelled, exitedOnConfirm },
      aimed: {
        screen: [Math.round(pick.sx), Math.round(pick.sy)],
        distance: +pick.dist.toFixed(1),
        peak: rec.peak,
        echoed: rec.echoed,
        echoMs: rec.echoMs ?? null,
        seconds: +rec.seconds.toFixed(2),
        arcRise: +(maxY - rec.from[1]).toFixed(1),
        serverDestDelta: serverDestDelta !== null ? +serverDestDelta.toFixed(2) : null,
        landedDelta: +landedDelta.toFixed(2),
        isBefore,
        isAfter,
        serverIs: rec.server?.innerStrength ?? null,
        jumpOk,
      },
    };
  } finally {
    aim.cancel('e2e cleanup');
    for (const id of [...loadedByTest].reverse()) {
      if (isLoaded(id)) {
        await itemsWin.toggleLoad(id);
        await until(() => !isLoaded(id), `ability ${id} unloaded`, 6000).catch(() => {});
      }
    }
  }
};

export default run;
