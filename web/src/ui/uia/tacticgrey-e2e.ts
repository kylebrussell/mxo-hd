/**
 * play.html?e2e=tacticgrey: ToolBar.uia Force Combat & Free Fire greyscale usability (./toolbar-tactics.ts;
 * client.dll UIRenderStyle_GreyScale_RezID 0x60000038, UpdateForceCombat 0x621039f0 -> CanForceCombat 0x621a1ff0,
 * UpdateFreeFire 0x62103db0 -> 0x62103e67 unarmed + CanFreeFire 0x621a22a0 + Tool/Range 0x621d0450).
 *
 * Checks at 1024x768:
 *  1. At rest with no target: both Image_Icon_ForceCombat and Image_Icon_FreeFire render greyscale (usable=0).
 *  2. Targeting an NPC outside melee range (>6 m): Force Combat stays greyscale (usable=0).
 *  3. Approaching a living non-Agent NPC within 6 m: Force Combat becomes full colour (usable=1, filter=none),
 *     while unarmed Free Fire (fists, slot 0x6b) stays greyscale (usable=0).
 *  4. Entering live interlock via Button_Force_Combat: Force Combat switches back to greyscale (usable=0),
 *     matching native 06-combat.jpg; withdrawing restores normal state.
 *  5. Equipping a Revolver (?additem 2565, Tool/Range = 16 m): with no target both stay greyscale; targeting a living
 *     NPC within 16 m lights up Free Fire in full colour (usable=1, filter=none); clearing target greys both again.
 */
import type { Hud } from '../index';
import type { CombatMount } from '../../combat/mount';
import type { EntityStore } from '../../game/entities';
import { FORCE_COMBAT_RANGE } from './toolbar-tactics';

export interface TacticGreyE2eOptions { hud: Hud; log(s: string): void }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
async function until<T>(f: () => T | null | undefined | false, ms: number, step = 150): Promise<T | undefined> {
  const end = performance.now() + ms;
  for (;;) { const v = f(); if (v) return v; if (performance.now() > end) return undefined; await sleep(step); }
}

const TOO_STRONG = /^Agent /;

function slotLook(name: 'Image_Icon_ForceCombat' | 'Image_Icon_FreeFire') {
  const e = q(`[data-name="${name}"]`);
  const filter = e ? getComputedStyle(e).filter : '';
  return {
    present: !!e,
    usable: e?.dataset.usable ?? null,
    grey: !!e?.classList.contains('uia-tactic-grey'),
    filter,
    isGreyFilter: /grayscale/.test(filter),
    isNormalFilter: filter === 'none' || filter === '',
    freefire: e?.dataset.freefire ?? null,
  };
}

export async function tacticGreyE2e(o: TacticGreyE2eOptions) {
  const out: Record<string, unknown> = {};
  const mp = (window as any).mxoPlay as {
    combat?: CombatMount;
    state?: { net?: { feet?: [number, number, number] }; world?: EntityStore };
    walkTo?: (x: number, z: number) => Promise<unknown>;
  } | undefined;
  try {
    const ready = await until(
      () => q('[data-name="Image_Icon_ForceCombat"]')?.dataset.usable !== undefined
        && q('[data-name="Image_Icon_FreeFire"]')?.dataset.usable !== undefined
        && q('[data-name="Button_Force_Combat"]') && mp?.combat && mp?.state?.net?.feet,
      30000, 200,
    );
    if (!ready) throw new Error('timed out waiting for ToolBar tactic icons and combat mount');
    const combat = mp!.combat!;
    const world = mp!.state!.world!;

    const livingNpcs = (includeAgents = true) => {
      const f = mp!.state!.net!.feet!;
      return [...world.entities.values()]
        .filter((e) => e.kind === 'npc' && e.pos && !e.dead
          && (includeAgents || !TOO_STRONG.test(e.name ?? ''))
          && Math.abs(e.pos[1] - f[1]) < 180
          && (o.hud.state.entities.get(e.view)?.health ?? 1) > 0)
        .map((e) => ({ e, d: Math.hypot(e.pos![0] - f[0], e.pos![2] - f[2]) }))
        .sort((a, b) => a.d - b.d);
    };

    // 1. At rest with no target -> both greyscale.
    o.hud.send.target(null);
    await until(() => slotLook('Image_Icon_ForceCombat').usable === '0' && slotLook('Image_Icon_FreeFire').usable === '0', 8000, 150);
    const restFc = slotLook('Image_Icon_ForceCombat');
    const restFf = slotLook('Image_Icon_FreeFire');
    out.atRest = { fc: restFc, ff: restFf };

    // 2. Out-of-range NPC (>6 m) -> Force Combat stays greyscale.
    const farCand = livingNpcs(true).find((c) => c.d > FORCE_COMBAT_RANGE + 150);
    let farOk = true;
    if (farCand) {
      combat.act.target(farCand.e.view);
      await sleep(700);
      const fc = slotLook('Image_Icon_ForceCombat');
      out.outOfRange = { name: farCand.e.name, d: Math.round(farCand.d), fc };
      farOk = fc.usable === '0' && fc.grey && fc.isGreyFilter;
    } else {
      out.outOfRange = { skipped: 'no NPC beyond 7.5 m' };
    }

    // 3. Approach a living non-Agent NPC within 6 m -> Force Combat full colour, unarmed Free Fire stays greyscale.
    const used = new Set<number>();
    let inRangeOk = false;
    let interlockOk = false;
    const tried: unknown[] = [];
    for (let i = 0; i < 3 && !interlockOk; i++) {
      const f = mp!.state!.net!.feet!;
      const cand = livingNpcs(false).find((c) => !used.has(c.e.view));
      if (!cand) break;
      used.add(cand.e.view);
      if (cand.d > 220 && mp!.walkTo) {
        const p = cand.e.pos!;
        await mp!.walkTo(p[0] + (f[0] - p[0]) / cand.d * 200, p[2] + (f[2] - p[2]) / cand.d * 200);
      }
      combat.act.target(cand.e.view);
      const lit = !!await until(() => slotLook('Image_Icon_ForceCombat').usable === '1', 8000, 150);
      const fcIn = slotLook('Image_Icon_ForceCombat');
      const ffUnarmed = slotLook('Image_Icon_FreeFire');
      inRangeOk = lit && fcIn.usable === '1' && !fcIn.grey && fcIn.isNormalFilter
        && ffUnarmed.freefire === 'fists' && ffUnarmed.usable === '0' && ffUnarmed.grey && ffUnarmed.isGreyFilter;
      out.inMeleeRange = { name: cand.e.name, d: Math.round(cand.d), fc: fcIn, ff: ffUnarmed };

      // 4. Enter interlock -> Force Combat turns greyscale again (matches 06-combat.jpg).
      q('[data-name="Button_Force_Combat"]')!.click();
      const started = !!await until(() => combat.inFight || combat.ui.inCombat, 12000, 150);
      let fcDuring = slotLook('Image_Icon_ForceCombat');
      let ffDuring = slotLook('Image_Icon_FreeFire');
      let exited = false;
      if (started) {
        await until(() => slotLook('Image_Icon_ForceCombat').usable === '0', 8000, 150);
        fcDuring = slotLook('Image_Icon_ForceCombat');
        ffDuring = slotLook('Image_Icon_FreeFire');
        interlockOk = fcDuring.usable === '0' && fcDuring.grey && fcDuring.isGreyFilter
          && ffDuring.usable === '0' && ffDuring.grey && ffDuring.isGreyFilter;
        combat.act.withdraw();
        exited = !!await until(() => !combat.inFight && !combat.ui.inCombat, 45000, 200);
        out.inInterlock = { started, fc: fcDuring, ff: ffDuring, exited };
      }
      tried.push({ view: cand.e.view, name: cand.e.name, lit, started, exited });
    }
    out.tried = tried;

    // 5. Armed Free Fire (?additem 2565, Revolver0, Tool/Range = 16 m).
    const slot0 = combat.freeFireSlot;
    o.hud.core.send.chat('?additem 2565');
    const armed = !!await until(
      () => combat.freeFireSlot !== slot0 && slotLook('Image_Icon_FreeFire').freefire === 'item',
      12000, 150,
    );
    let armedOk = false;
    if (armed) {
      // With no target, armed Free Fire is still greyscale.
      o.hud.send.target(null);
      await until(() => slotLook('Image_Icon_FreeFire').usable === '0', 8000, 150);
      const ffNoTarget = slotLook('Image_Icon_FreeFire');

      // Prefer an NPC between 7 m and 15 m (proves Force Combat 6 m grey while Free Fire 16 m full colour); else any <= 15 m.
      const list = livingNpcs(true);
      const mid = list.find((c) => c.d > FORCE_COMBAT_RANGE + 100 && c.d < 1500);
      let gunTarget = mid ?? list.find((c) => c.d < 1500);
      if (!gunTarget && list[0] && mp!.walkTo) {
        const f = mp!.state!.net!.feet!;
        const p = list[0].e.pos!;
        await mp!.walkTo(p[0] + (f[0] - p[0]) / list[0].d * 900, p[2] + (f[2] - p[2]) / list[0].d * 900);
        gunTarget = livingNpcs(true).find((c) => c.d < 1500);
      }
      let ffTargeted = slotLook('Image_Icon_FreeFire');
      let fcTargeted = slotLook('Image_Icon_ForceCombat');
      let actualDist = gunTarget?.d ?? 0;
      if (gunTarget) {
        combat.act.target(gunTarget.e.view);
        await until(() => slotLook('Image_Icon_FreeFire').usable === '1', 8000, 150);
        ffTargeted = slotLook('Image_Icon_FreeFire');
        fcTargeted = slotLook('Image_Icon_ForceCombat');
        const fNow = mp!.state!.net!.feet;
        if (fNow && gunTarget.e.pos) actualDist = Math.hypot(gunTarget.e.pos[0] - fNow[0], gunTarget.e.pos[2] - fNow[2]);
      }

      // Clearing target greys both again.
      o.hud.send.target(null);
      await until(() => slotLook('Image_Icon_FreeFire').usable === '0' && slotLook('Image_Icon_ForceCombat').usable === '0', 8000, 150);
      const fcCleared = slotLook('Image_Icon_ForceCombat');
      const ffCleared = slotLook('Image_Icon_FreeFire');

      const midOk = actualDist <= FORCE_COMBAT_RANGE + 30 || (fcTargeted.usable === '0' && fcTargeted.grey && fcTargeted.isGreyFilter);
      armedOk = ffNoTarget.usable === '0' && ffNoTarget.grey && ffNoTarget.isGreyFilter
        && ffTargeted.usable === '1' && !ffTargeted.grey && ffTargeted.isNormalFilter
        && midOk
        && fcCleared.usable === '0' && fcCleared.grey && ffCleared.usable === '0' && ffCleared.grey;
      out.armedFreeFire = {
        slot: combat.freeFireSlot,
        target: gunTarget ? { name: gunTarget.e.name, d: Math.round(actualDist), midRange: actualDist > FORCE_COMBAT_RANGE + 30 } : null,
        ffNoTarget, ffTargeted, fcTargeted, fcCleared, ffCleared,
      };
    } else {
      out.armedFreeFire = { error: 'did not pick added Revolver (2565) as Free Fire weapon' };
    }

    const restOk = restFc.usable === '0' && restFc.grey && restFc.isGreyFilter
      && restFf.usable === '0' && restFf.grey && restFf.isGreyFilter;
    const exitedOk = (out.inInterlock as { exited?: boolean } | undefined)?.exited === true;
    out.pass = restOk && farOk && inRangeOk && interlockOk && exitedOk && armedOk;
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message });
  } finally {
    try {
      if (mp?.combat?.inFight || mp?.combat?.ui.inCombat) mp.combat.act.withdraw();
      o.hud.send.target(null);
    } catch { /* ignore cleanup errors */ }
  }
  o.log(`tacticgrey e2e: ${JSON.stringify(out)}`);
  return out;
}
