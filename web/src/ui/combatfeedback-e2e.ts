/**
 * play.html?e2e=combatfeedback: live server verification of stock combat, ability, refusal, XP, and corpse-loot Info
 * feedback in Chat_SystemList_Anchor:
 *  1. 81 67 SERVER_ABILITY_MESSAGE: casts Hyper-Speed (12) twice -> real live 81 67 buff activation & refresh
 *     ("You have refreshed your already running Hyper-Speed ability."), 0 unknown 81 67 RPCs, line rendered in
 *     Chat_SystemList_Anchor with Text_Chat_System_Ability colour.
 *  2. 80 ba SERVER_ABILITY_REFUSAL: casts an unloaded ability (454) -> real live 80 ba error 7 -> exact stock
 *     "You do not have this ability loaded." in Chat_SystemList_Anchor (single line, no modal popup, no raw "error 7").
 *  3. 80 e6 Experience gain: `?addexp 125` -> real live 80 e6 -> exact stock "You gained 125 experience from fighting."
 *     in Chat_SystemList_Anchor.
 *  4. 80 e7 Information gain from corpse Take All (reason 0x17): weakens nearby hostiles (`?weaken 1`), kills the
 *     nearest non-Agent hostile NPC in close combat, opens the corpse loot window (Container_BG), clicks Take All
 *     (Container_Button_TakeAll) -> real live 80 e7 reason 0x17 -> exact stock
 *     "You gained <N> information from searching a body." in Chat_SystemList_Anchor.
 */
import type { Hud } from './index';
import type { CombatMount } from '../combat/mount';
import type { EntityStore } from '../game/entities';
import { ABILITY_STRING } from '../net/ability-message';

export interface CombatFeedbackE2eOptions { hud: Hud; log(s: string): void }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const drawn = (e: Element | null) => !!e && (e as HTMLElement).getClientRects().length > 0
  && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden';

async function until<T>(f: () => T | null | undefined | false, ms: number, step = 150): Promise<T | undefined> {
  const end = performance.now() + ms;
  for (;;) { const v = f(); if (v) return v; if (performance.now() > end) return undefined; await sleep(step); }
}

const TOO_STRONG = /^Agent /;
const HYPER_SPEED = 12;
const UNLOADED_ABILITY = 454;

export async function combatFeedbackE2e(o: CombatFeedbackE2eOptions) {
  const out: Record<string, unknown> = {};
  const mp = (window as any).mxoPlay as {
    combat?: CombatMount;
    state?: { net?: { feet?: [number, number, number] }; world?: EntityStore };
    walkTo?: (x: number, z: number) => Promise<unknown>;
  } | undefined;
  const st = o.hud.state;

  try {
    const ready = await until(
      () => q('[data-name="Chat_SystemList_Anchor"]') && q('[data-name="Button_Force_Combat"]')
        && mp?.combat && o.hud.data.strings,
      30000, 200,
    );
    if (!ready) throw new Error('timed out waiting for HUD, strings, and combat mount');
    const combat = mp!.combat!;
    const world = mp!.state!.world!;
    const sysText = () => q('[data-name="Chat_SystemList_Anchor"]')?.textContent ?? '';
    const chatSince = (idx: number) => st.chat.slice(idx).map((c) => ({ ch: c.line.channel, text: c.line.text }));

    // 1. Live 81 67: cast Hyper-Speed (12) twice (load into a free slot first if not loaded).
    const ab0 = st.abilityMessages.length;
    const chat0 = st.chat.length;
    const hasSpeed = [...st.loaded.values()].some((a) => a.id === HYPER_SPEED);
    if (!hasSpeed) {
      let freeSlot = 0;
      while (st.loaded.has(freeSlot) && freeSlot < 20) freeSlot++;
      o.hud.send.load(HYPER_SPEED, 1, freeSlot);
      await until(() => [...st.loaded.values()].some((a) => a.id === HYPER_SPEED), 5000, 150);
    }
    o.hud.send.target(null);
    await sleep(200);
    o.hud.send.cast(HYPER_SPEED);
    const first8167 = !!await until(() => st.abilityMessages.length > ab0, 6000, 150);
    await sleep(600);
    o.hud.send.cast(HYPER_SPEED);
    const refreshLine = await until(
      () => chatSince(chat0).find((l) => /refreshed your already running Hyper-Speed ability/i.test(l.text))?.text,
      8000, 150,
    );
    const refreshInDom = !!await until(
      () => /refreshed your already running Hyper-Speed ability/i.test(sysText()),
      3000, 150,
    );
    const refreshMsg = st.abilityMessages.slice(ab0).find((a) => a.msg.stringId === ABILITY_STRING.buffRefreshedSelf);
    out.abilityMessage = {
      received: st.abilityMessages.length - ab0,
      first8167,
      refreshPacket: !!refreshMsg,
      refreshLine: refreshLine ?? null,
      refreshInDom,
      unknown8167: st.stats.unknownOps.get(0x8167) ?? 0,
      ok: first8167 && !!refreshMsg && !!refreshLine && refreshInDom && (st.stats.unknownOps.get(0x8167) ?? 0) === 0,
    };

    // 2. Live 80 ba refusal: cast an unloaded ability (454) -> stock "You do not have this ability loaded."
    const chatRef0 = st.chat.length;
    const ref0 = st.refusals.length;
    o.hud.send.cast(UNLOADED_ABILITY);
    const gotRefusal = !!await until(() => st.refusals.length > ref0, 5000, 150);
    const refLines = await until(
      () => {
        const ls = chatSince(chatRef0).filter((l) => l.text === 'You do not have this ability loaded.');
        return ls.length > 0 ? ls : undefined;
      },
      4000, 150,
    );
    const refInDom = !!await until(() => sysText().includes('You do not have this ability loaded.'), 3000, 150);
    await sleep(300);
    const postRef = chatSince(chatRef0);
    const syntheticLeak = postRef.some((l) => /refused \((error|not loaded)/i.test(l.text));
    const modalLeak = postRef.some((l) => l.ch === 'modal');
    out.abilityRefusal = {
      gotRefusal,
      count: refLines?.length ?? 0,
      refInDom,
      syntheticLeak,
      modalLeak,
      ok: gotRefusal && (refLines?.length ?? 0) === 1 && refInDom && !syntheticLeak && !modalLeak,
    };

    // 3. Live 80 e6 Experience gain: ?addexp 125 -> "You gained 125 experience from fighting."
    const chatExp0 = st.chat.length;
    const exp0 = st.expGains.length;
    o.hud.core.submitChat('?addexp 125', 'area');
    const gotExp = !!await until(() => st.expGains.length > exp0, 5000, 150);
    const expLine = await until(
      () => chatSince(chatExp0).find((l) => l.text === 'You gained 125 experience from fighting.')?.text,
      4000, 150,
    );
    const expInDom = !!await until(() => sysText().includes('You gained 125 experience from fighting.'), 3000, 150);
    out.expGain = {
      gotExp,
      line: expLine ?? null,
      expInDom,
      ok: gotExp && !!expLine && expInDom,
    };

    // 4. Live 80 e7 Information gain from corpse Take All (reason 0x17):
    //    weaken nearby hostile NPCs, kill the nearest one, click Take All on Container_BG -> "You gained N information from searching a body."
    o.hud.core.submitChat('?weaken 1', 'area');
    await sleep(500);
    const chatLoot0 = st.chat.length;
    const info0 = st.infoDeltas.length;
    let looted = false;
    let corpseName: string | null = null;
    const tried = new Set<number>();
    for (let attempt = 0; attempt < 3 && !looted; attempt++) {
      const f = mp!.state!.net!.feet!;
      const agents = [...world.entities.values()].filter((e) => e.kind === 'npc' && e.pos && TOO_STRONG.test(e.name ?? ''));
      const nearAgent = (p: [number, number, number]) => agents.some((a) => Math.hypot(a.pos![0] - p[0], a.pos![2] - p[2]) < 600);
      const pool = [...world.entities.values()]
        .filter((e) => e.kind === 'npc' && e.pos && !e.dead && !tried.has(e.view) && !TOO_STRONG.test(e.name ?? '')
          && Math.abs(e.pos[1] - f[1]) < 200 && (st.entities.get(e.view)?.health ?? 1) > 0)
        .map((e) => ({ e, d: Math.hypot(e.pos![0] - f[0], e.pos![2] - f[2]), safe: !nearAgent(e.pos!) }));
      const cand = pool.sort((a, b) => (a.safe === b.safe ? a.d - b.d : a.safe ? -1 : 1))[0];
      if (!cand) break;
      tried.add(cand.e.view);
      corpseName = cand.e.name ?? null;
      if (cand.d > 220 && mp!.walkTo) {
        const p = cand.e.pos!;
        await mp!.walkTo(p[0] + (f[0] - p[0]) / cand.d * 180, p[2] + (f[2] - p[2]) / cand.d * 180);
      }
      combat.act.target(cand.e.view);
      await sleep(300);
      q('[data-name="Button_Force_Combat"]')!.click();
      const takeAll = await until(
        () => {
          for (const bg of document.querySelectorAll<HTMLElement>('[data-name="Container_BG"]')) {
            if (!drawn(bg)) continue;
            const btn = bg.querySelector<HTMLButtonElement>('[data-name="Container_Button_TakeAll"]');
            if (btn && !btn.disabled) return btn;
          }
          return undefined;
        },
        25000, 200,
      );
      if (takeAll) {
        takeAll.click();
        looted = !!await until(() => st.infoDeltas.length > info0, 6000, 150);
      } else if (combat.ui.inCombat) {
        combat.act.withdraw();
        await until(() => !combat.ui.inCombat, 15000, 200);
      }
    }
    const bodyDelta = st.infoDeltas.slice(info0).find((d) => d.reason === 0x17 && d.delta > 0);
    const wantLootLine = bodyDelta ? `You gained ${bodyDelta.delta.toLocaleString('en-US')} information from searching a body.` : null;
    const lootLine = wantLootLine
      ? await until(() => chatSince(chatLoot0).find((l) => l.text === wantLootLine)?.text, 4000, 150)
      : undefined;
    const lootInDom = wantLootLine
      ? !!await until(() => sysText().includes(wantLootLine), 3000, 150)
      : false;
    out.corpseLootInfo = {
      corpseName,
      looted,
      delta: bodyDelta ?? null,
      line: lootLine ?? null,
      lootInDom,
      ok: looted && !!bodyDelta && !!lootLine && lootInDom,
    };

    const a = out.abilityMessage as { ok: boolean };
    const r = out.abilityRefusal as { ok: boolean };
    const x = out.expGain as { ok: boolean };
    const l = out.corpseLootInfo as { ok: boolean };
    out.pass = a.ok && r.ok && x.ok && l.ok;
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message });
  } finally {
    try {
      if (mp?.combat?.ui.inCombat) mp.combat.act.withdraw();
      o.hud.send.target(null);
      if (st.self.isDead) {
        o.hud.send.respawn();
        await until(() => !st.self.isDead, 5000, 200);
      }
    } catch { /* ignore cleanup errors */ }
  }
  o.log(`combatfeedback e2e: ${JSON.stringify(out)}`);
  return out;
}
