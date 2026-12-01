/**
 * play.html?e2e=conditions: the condition icons under the player and target windows (src/ui/uia/conditions.ts)
 * against the disposable server (MXO_DEV_COMMANDS=1):
 *   1. self:   /sit sets the own ConditionStateFlags' sitting bit (0x00200000, EmoteHandler.SetStance) -> the
 *              "Sitting" icon in BuffHud_CondFlag_List; /stand clears it -> the icon goes.
 *   2. target: ?socialbot summons a server-played player next to us; targeting it, ?socialbot sit sets its sitting bit
 *              in its view -> the "Sitting" icon in Target_CondFlag_List; ?socialbot stand clears it; ?socialbot off.
 * Each icon must also have its art (a background image from the install's state icon). While sitting, the buff bar
 * (src/ui/combat.ts) must not list the sitting effect (ability 671, six stat records, AbilityClass 4), as the stock
 * BuffsHud doesn't; a Health Bolster pill's buff (ability 187) must be one entry.
 */
import type { Hud } from '../index';
import type { CombatHud } from '../combat';
import { itemCastRecord } from '../../net/items';

export interface ConditionsE2eOptions { hud: Hud; log(s: string): void; combat?: Pick<CombatHud, 'activeBuffs'> }

const SITTING = 0x00200000;
/** The sitting stance's effect (hds AbilityBuffs.SittingEffect, GOB 671, AbilityClass 4) and its stat records. */
const SIT_EFFECT = 671, SIT_EFFECT_RECORDS = 6;
/** A Health Bolster pill (item 2407, src/net/items.ts PILLS) casts PillBolsterHealthAbility 187: AbilityClass 0. */
const PILL = 2407, PILL_ABILITY = 187;
/** The buff bar's (src/ui/combat.ts) icons for an ability. */
const buffBarEntries = (ability: number) => document.querySelectorAll(`.mxo-cp.buffs .buff[data-ability="${ability}"]`).length;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 10000, every = 100): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(every);
  }
}

/** The icons shown in one of the lists: their data-cond names, and whether each has its art. */
function icons(list: string) {
  const els = [...document.querySelectorAll<HTMLElement>(`[data-name="${list}"] .uia-cond`)];
  return els.map((e) => ({ key: e.dataset.cond ?? '', art: !!e.style.backgroundImage, title: e.title }));
}

export async function conditionsE2e(o: ConditionsE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const chat = (t: string) => hud.core.submitChat(t, 'area');
  const out: Record<string, any> = { steps: {} as Record<string, any> };
  const step = async (name: string, f: () => Promise<Record<string, unknown>>) => {
    const t = performance.now();
    try { const r = await f(); out.steps[name] = { ...r, ms: Math.round(performance.now() - t) }; log(`conditions e2e ${name}: ${JSON.stringify(r)}`); }
    catch (e) { out.steps[name] = { pass: false, error: (e as Error).message, ms: Math.round(performance.now() - t) }; log(`conditions e2e ${name} failed: ${(e as Error).message}`); }
  };
  const sitting = (list: string) => icons(list).find((i) => i.key === 'sitting' && i.art);
  const sitEffect = () => o.combat?.activeBuffs().filter((b) => b.ability === SIT_EFFECT) ?? [];

  await step('self', async () => {
    const list = 'BuffHud_CondFlag_List';
    if (sitting(list)) throw new Error('a sitting icon before /sit');
    chat('/sit');
    await until(() => ((st.self.conditions ?? 0) & SITTING) !== 0, 'the own sitting bit (ConditionStateFlags 0x00200000)');
    const shown = await until(() => sitting(list), 'the Sitting icon (with its art) in BuffHud_CondFlag_List', 5000);
    // The buff bar: sitting's effect (ability 671) arrives as six `80 bc` stat records. The stock BuffsHud lists an
    // ability once (src/ui/combat.ts buffEntries) and leaves class-4 abilities out (hiddenFromBuffBar): none for 671,
    // the condition icon above stands for it. Wait for all six records and the ability's GOB fields, then count.
    const records = await until(() => { const n = sitEffect().length; return n >= SIT_EFFECT_RECORDS && n; }, `the ${SIT_EFFECT_RECORDS} records of the sitting effect (ability ${SIT_EFFECT})`, 5000);
    await sleep(1500);
    const entries = buffBarEntries(SIT_EFFECT);
    if (entries !== 0) throw new Error(`the buff bar shows ${entries} entries for the sitting effect (AbilityClass 4), not 0 (${records} records)`);
    chat('/stand');
    await until(() => ((st.self.conditions ?? 0) & SITTING) === 0, 'the own sitting bit cleared');
    await until(() => !sitting(list), 'the Sitting icon gone', 5000);
    await until(() => sitEffect().length === 0, 'the sitting effect records gone', 5000);
    return { pass: true, title: shown.title, sitEffect: { records, entries } };
  });

  // The loaded passives' records (kinds 0x45 / 0x55, and their grants: locator type 3) are in the bar's input since the
  // stock rule replaced the kind filter (src/ui/combat.ts listedInBuffBar); none may show (no status category).
  await step('passives', async () => {
    if (!o.combat) throw new Error('no combat HUD');
    const passive = (b: { kind: number }) => (b.kind & 0xff) === 0x45 || (b.kind & 0xff) === 0x55 || b.kind >>> 8 === 3;
    const records = o.combat.activeBuffs().filter(passive);
    await sleep(1500);
    const abilities = [...new Set(records.map((b) => b.ability))];
    const shown = abilities.filter((a) => buffBarEntries(a) > 0);
    return { pass: shown.length === 0, records: records.length, abilities: abilities.length, shown, ...(records.length ? {} : { vacuous: 'no passive or grant records on this character' }) };
  });

  // A buff the stock bar does show: one entry, with its art, for the pill's ability (several records or one).
  await step('buffBar', async () => {
    if (!o.combat) throw new Error('no combat HUD');
    chat(`?additem ${PILL}`);
    const pill = await until(() => [...st.inventory.values()].find((i) => i.goid === PILL), `item ${PILL} in the inventory`, 10000);
    hud.core.client.rpc(itemCastRecord(PILL_ABILITY, pill.slot));
    const records = await until(() => { const n = o.combat!.activeBuffs().filter((b) => b.ability === PILL_ABILITY).length; return n > 0 && n; }, `the pill's buff records (ability ${PILL_ABILITY})`, 10000);
    const el = await until(() => document.querySelector<HTMLElement>(`.mxo-cp.buffs .buff[data-ability="${PILL_ABILITY}"]`), `the pill's buff bar entry`, 5000);
    const entries = buffBarEntries(PILL_ABILITY);
    await until(() => !!el.style.backgroundImage, "the entry's icon", 5000).catch(() => undefined);
    return { pass: entries === 1, records, entries, art: !!el.style.backgroundImage, title: el.title.split('\n')[0] };
  });

  await step('target', async () => {
    const list = 'Target_CondFlag_List';
    chat('?socialbot');
    const bot = await until(() => [...st.entities.values()].find((e) => e.kind === 'player' && /socialbot/i.test(e.name)), 'SocialBot in view', 15000, 200);
    hud.send.target(bot.view);
    await until(() => st.target === bot.view, 'SocialBot targeted');
    await sleep(500);
    const before = icons(list).map((i) => i.key);
    chat('?socialbot sit');
    const flags = () => hud.core.game.conditions?.(bot.view) ?? st.entities.get(bot.view)?.conditions ?? 0;
    await until(() => (flags() & SITTING) !== 0, "SocialBot's sitting bit in its view", 10000);
    const shown = await until(() => sitting(list), 'the Sitting icon (with its art) in Target_CondFlag_List', 5000);
    chat('?socialbot stand');
    await until(() => (flags() & SITTING) === 0, "SocialBot's sitting bit cleared", 10000);
    await until(() => !sitting(list), 'the Sitting icon gone from the target window', 5000);
    chat('?socialbot off');
    return { pass: !before.includes('sitting'), bot: bot.name, before, title: shown.title };
  });

  out.pass = Object.values(out.steps).every((s: any) => s.pass);
  return out;
}
