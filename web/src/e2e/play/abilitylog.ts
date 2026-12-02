/**
 * ?e2e=abilitylog: live server verification of 81 67 ability combat-log formatting, arrival ordering, and floaters:
 *  1. Loads WebRunner's owned Hacker/Movement chain [2, 1006, 45, 77, 57, 52, 71, 170, 62, 184] bottom-up (restored
 *     in `finally` for clean back-to-back reruns).
 *  2. Casts Hyper-Sprint (184): verifies live 81 67 `%4I` activation line (0x7c0000e6) formats to
 *     "Your movement speed increases by 15 percent!" and renders in Chat_SystemList_Anchor with zero leftover `%` tokens.
 *  3. Casts Movement Accelerator 1.0 (62) while Hyper-Sprint is active (both StackingType 27): verifies server 81 67
 *     buff refresh (0x7a00014f, "You have refreshed your already running Movement Accelerator 1.0 ability.") AND
 *     activation (0x7c0000e6, "Your movement speed increases by 10 percent!") arrive and render in exact wire order.
 *  4. Casts Logic Barrage 1.0 (57) at a nearby live non-Agent NPC: verifies the live viral contest 81 67 line renders
 *     in Chat_SystemList_Anchor, any deflect/81 67 damage floats in CombatHud.shown.abilityFloaters, and
 *     combat.checks().damage.match remains true.
 */
import type { PlayE2e } from '../registry';
import { ABILITY_STRING } from '../../net/ability-message';
import { HYPER_SPRINT_ABILITY } from '../../input/movement';
import { currentItems } from '../../ui/items';
import { pickRangedTarget } from '../../ui/items/ranged';

const MOVEMENT_ACCEL_1 = 62;
const LOGIC_BARRAGE = 57;
const HACKER_STYLE = 1006;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 12000, every = 80): Promise<T> {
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
  const combat = await until(() => mp?.combat, 'combat mount', 15000);
  const client = play.client();
  const st = hud.state;
  const itemsWin = await until(() => currentItems?.abilities, 'abilities window', 10000);
  await until(() => document.querySelector('[data-name="Chat_SystemList_Anchor"]') && hud.data.strings, 'Chat_SystemList_Anchor and strings', 15000);

  const isLoaded = (id: number) => [...st.loaded.values()].some((a) => a.id === id);
  const loadedByTest: number[] = [];

  const chain = [2, HACKER_STYLE, 45, 77, LOGIC_BARRAGE, 52, 71, 170, MOVEMENT_ACCEL_1, HYPER_SPRINT_ABILITY];
  for (const id of chain) {
    if (!isLoaded(id)) {
      await itemsWin.toggleLoad(id);
      await until(() => isLoaded(id), `ability ${id} loaded`, 8000);
      loadedByTest.push(id);
    }
  }

  const sysText = () => document.querySelector<HTMLElement>('[data-name="Chat_SystemList_Anchor"]')?.textContent ?? '';
  const chatSince = (idx: number) => st.chat.slice(idx).map((c) => ({ ch: c.line.channel, text: c.line.text }));
  const hasBuff = (id: number) => (combat.ui.activeBuffs() as { ability: number }[]).some((b) => b.ability === id);

  try {
    // 1. Cast Hyper-Sprint (184) -> 0x7c0000e6 numeric `%4I` activation line.
    hud.send.target(null);
    if (hasBuff(HYPER_SPRINT_ABILITY)) {
      await until(() => (st.cooldowns.get(HYPER_SPRINT_ABILITY)?.until ?? 0) <= performance.now(), 'Hyper-Sprint toggle-off ready', 10000, 100);
      hud.send.cast(HYPER_SPRINT_ABILITY);
      await until(() => !hasBuff(HYPER_SPRINT_ABILITY), 'Hyper-Sprint toggled off before test', 8000, 100).catch(() => {});
      await sleep(700);
    }
    await until(() => st.self.is >= 25 && ((st.cooldowns.get(HYPER_SPRINT_ABILITY)?.until ?? 0) <= performance.now()), 'Hyper-Sprint ready', 15000, 100);
    const chat0 = st.chat.length;
    hud.send.cast(HYPER_SPRINT_ABILITY);
    const sprint = await until(
      () => chatSince(chat0).find((l) => /^Your movement speed increases by \d+ percent!$/.test(l.text)),
      '81 67 Hyper-Sprint activation line (0x7c0000e6)', 10000, 60,
    );
    await sleep(150);
    const sprintInDom = sysText().includes(sprint.text);

    // 2. Cast Movement Accelerator 1.0 (62) while Hyper-Sprint is active (both StackingType 27) ->
    //    server replaces Hyper-Sprint and emits 0x7a00014f refresh THEN 0x7c0000e6 activation in wire order.
    await sleep(600);
    await until(() => st.self.is >= 20 && ((st.cooldowns.get(MOVEMENT_ACCEL_1)?.until ?? 0) <= performance.now()), 'Movement Accelerator 1.0 ready', 15000, 100);
    const chat1 = st.chat.length;
    hud.send.cast(MOVEMENT_ACCEL_1);
    const refText = 'You have refreshed your already running Movement Accelerator 1.0 ability.';
    const accelText = 'Your movement speed increases by 10 percent!';
    await until(
      () => {
        const lines = chatSince(chat1);
        return lines.some((l) => l.text === refText) && lines.some((l) => l.text === accelText);
      },
      '81 67 Movement Accelerator 1.0 refresh + activation lines', 12000, 60,
    );
    await sleep(150);
    const lines1 = chatSince(chat1);
    const refIdx = lines1.findIndex((l) => l.text === refText);
    const accelIdx = lines1.findIndex((l) => l.text === accelText);
    const orderOk = refIdx >= 0 && accelIdx > refIdx;
    const refreshInDom = sysText().includes(refText) && sysText().includes(accelText);

    // 3. Hostile viral cast (Logic Barrage 1.0, ability 57) -> live viral contest line + damage.match preserved.
    let viral: Record<string, unknown> = { skipped: true };
    const selfPos = hud.core.game.position();
    const npcs = [...st.entities.values()]
      .filter((e) => e.kind === 'npc' && e.pos)
      .map((e) => ({ view: e.view, name: e.name, dead: e.health === 0 || !!mp.world?.entities?.get(e.view)?.dead, pos: e.pos as [number, number, number] }));
    const picked = selfPos ? pickRangedTarget(selfPos, npcs) : null;
    if (picked) {
      await until(() => st.self.is >= 15 && ((st.cooldowns.get(LOGIC_BARRAGE)?.until ?? 0) <= performance.now()), 'Logic Barrage ready', 12000, 100);
      hud.send.target(picked.npc.view);
      await sleep(250);
      const ab3 = st.abilityMessages.length;
      const chat3 = st.chat.length;
      const floatBefore = combat.ui.shown.abilityFloaters.length;
      hud.send.cast(LOGIC_BARRAGE);
      const contestPkt = await until(
        () => st.abilityMessages.slice(ab3).find((a) =>
          a.msg.stringId === ABILITY_STRING.viralHit || a.msg.stringId === ABILITY_STRING.viralDeflect),
        '81 67 Logic Barrage viral contest packet', 12000, 60,
      );
      const isDeflect = contestPkt.msg.stringId === ABILITY_STRING.viralDeflect;
      const contestLine = await until(
        () => chatSince(chat3).find((l) =>
          isDeflect ? /deflected .*Logic Barrage 1\.0 attack\.$/.test(l.text) : /hit .*with a Logic Barrage 1\.0 attack\.$/.test(l.text)),
        '81 67 Logic Barrage chat line', 5000, 60,
      );
      await sleep(150);
      const contestInDom = sysText().includes(contestLine.text);
      const floaters = combat.ui.shown.abilityFloaters.slice(floatBefore);
      const floaterOk = !isDeflect || floaters.some((f: { kind: string; text: string }) => f.kind === 'miss' && f.text === 'deflect');
      viral = {
        skipped: false,
        target: picked.npc.name,
        outcome: isDeflect ? 'deflect' : 'hit',
        contestText: contestLine.text,
        contestChannel: contestLine.ch,
        contestInDom,
        floaterCount: floaters.length,
        floaterOk,
        pass: contestInDom && floaterOk,
      };
      client.chat('?heal');
      await sleep(250);
    }

    const damageMatch = combat.checks().damage.match;
    const noLeftoverTokens = chatSince(chat0).every((l) => !/%[0-9a-zA-Z]/.test(l.text));
    const viralOk = viral.skipped ? true : !!viral.pass;
    const pass = sprintInDom && orderOk && refreshInDom && viralOk && damageMatch && noLeftoverTokens;
    return {
      pass,
      sprint: { text: sprint.text, channel: sprint.ch, inDom: sprintInDom },
      refresh: { refText, accelText, orderOk, inDom: refreshInDom },
      viral,
      damageMatch,
      noLeftoverTokens,
    };
  } finally {
    hud.send.target(null);
    for (const id of [...loadedByTest].reverse()) {
      if (isLoaded(id)) {
        await itemsWin.toggleLoad(id);
        await until(() => !isLoaded(id), `ability ${id} unloaded`, 6000).catch(() => {});
      }
    }
  }
};

export default run;
