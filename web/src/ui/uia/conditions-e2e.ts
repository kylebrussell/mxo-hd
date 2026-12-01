/**
 * play.html?e2e=conditions: the condition icons under the player and target windows (src/ui/uia/conditions.ts)
 * against the disposable server (MXO_DEV_COMMANDS=1):
 *   1. self:   /sit sets the own ConditionStateFlags' sitting bit (0x00200000, EmoteHandler.SetStance) -> the
 *              "Sitting" icon in BuffHud_CondFlag_List; /stand clears it -> the icon goes.
 *   2. target: ?socialbot summons a server-played player next to us; targeting it, ?socialbot sit sets its sitting bit
 *              in its view -> the "Sitting" icon in Target_CondFlag_List; ?socialbot stand clears it; ?socialbot off.
 * Each icon must also have its art (a background image from the install's state icon).
 */
import type { Hud } from '../index';

export interface ConditionsE2eOptions { hud: Hud; log(s: string): void }

const SITTING = 0x00200000;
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

  await step('self', async () => {
    const list = 'BuffHud_CondFlag_List';
    if (sitting(list)) throw new Error('a sitting icon before /sit');
    chat('/sit');
    await until(() => ((st.self.conditions ?? 0) & SITTING) !== 0, 'the own sitting bit (ConditionStateFlags 0x00200000)');
    const shown = await until(() => sitting(list), 'the Sitting icon (with its art) in BuffHud_CondFlag_List', 5000);
    chat('/stand');
    await until(() => ((st.self.conditions ?? 0) & SITTING) === 0, 'the own sitting bit cleared');
    await until(() => !sitting(list), 'the Sitting icon gone', 5000);
    return { pass: true, title: shown.title };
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
