/**
 * play.html?e2e=parity&steps=teamfind: the team window's Seek and Find (./team-find*.ts) against a disposable server,
 * every action a click on the stock widgets:
 *   1. MissionTeamManagement.uia's Seek: "You flag yourself as looking for team." (80 91 00) and the button highlighted;
 *      again: "You are no longer flagged as looking for a team." (80 91 01).
 *   2. ?socialbot seek puts SocialBot on the seekers list. Find opens MissionTeamFind.uia, which searches your level
 *      ± 5 at once (80 92 → 80 93).
 *   3. Advanced Find with Min 0: the client's "ERROR!" box. Min 1, Max 50, Find: SocialBot's row
 *      (MissionTeamFindListItem.uia: name, level, discipline).
 *   4. Select it, Invite (80 8c): SocialBot accepts and joins the team. Then leave the team and dismiss the bot, so the
 *      step reruns on one database.
 */
import type { Hud } from '../index';
import type { TeamWindow } from '../s8social/group-windows';
import type { TeamFindWindows } from './team-find-window';
import { TF_FALLBACK, TF_STR } from './team-find';

export interface TeamFindE2eHooks { team: TeamWindow; teamFind: TeamFindWindows }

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

export async function teamFindE2e(h: TeamFindE2eHooks, hud: Hud, chat: (t: string) => void, log: (s: string) => void): Promise<Record<string, unknown>> {
  const st = hud.state, r: Record<string, unknown> = {};
  const str = (id: number) => hud.data.str(id) ?? TF_FALLBACK[id];
  const line = (t: number, re: RegExp, what: string, ms = 8000) => until(() => st.chat.find((c) => c.at >= t && c.line.kind === 'system' && re.test(c.line.text))?.line.text, what, ms);
  const { team, teamFind: f } = h, m = f.m;
  // A team left over from a run that stopped half-way: leave it first.
  if (st.team) { team.leave(); await until(() => !st.team, 'the old team gone', 8000).catch(() => null); }

  // 1. Seek, on and off.
  await team.toggle(true);
  const tv = await until(() => team.win?.isOpen && team.win.view, 'MissionTeamManagement.uia');
  const seekBtn = () => tv.node('MissionTeam_Button_Seek')?.el;
  if (m.seeking) click(seekBtn(), 'Seek'); // a mount that still seeks from an earlier run
  let t = performance.now();
  click(seekBtn(), 'Seek');
  const on = await line(t, /looking for team/, 'the Seek line');
  const highlighted = !!seekBtn()?.classList.contains('tf-seeking');
  t = performance.now();
  click(seekBtn(), 'Seek');
  const off = await line(t, /no longer flagged/, 'the second Seek line');
  r.seek = { on, highlighted, off, unhighlighted: !seekBtn()?.classList.contains('tf-seeking') };

  // 2. SocialBot seeks; Find searches your level ± 5 at once.
  t = performance.now();
  chat('?socialbot seek');
  r.bot = await line(t, /SocialBot is looking for a team/, '?socialbot seek');
  click(tv.node('MissionTeam_Button_Find')?.el, 'Find');
  const fv = await until(() => f.find?.isOpen && f.find.view, 'MissionTeamFind.uia');
  await until(() => !m.pending && m.results, 'the first search answer (80 93)', 8000);
  const results = () => fv.node('MissionTeamFind_Results')?.el;
  r.first = { search: { ...m.search }, rows: m.results!.length, shown: results()?.querySelector('[data-status]') ? results()!.textContent?.trim() : `${results()?.querySelectorAll('.tf-row').length} row(s)` };

  // 3. Advanced Find: the level check, then 1..50.
  click(fv.node('Advanced_Find')?.el, 'Advanced Find');
  const av = await until(() => f.advanced?.isOpen && f.advanced.view, 'MissionTeamAdvancedFind.uia');
  const setLevels = (lo: string, hi: string) => {
    for (const [n, v] of [['MissionAdvancedFind_MinLevel', lo], ['MissionAdvancedFind_MaxLevel', hi]]) { const i = av.node(n)!.input!; i.value = v; i.dispatchEvent(new Event('input')); }
  };
  setLevels('0', '50');
  const boxes = () => [...document.querySelectorAll<HTMLElement>('[data-layout^="s8-mb-"]')];
  const before = boxes().length;
  click(av.node('button2')?.el, 'Find (advanced)');
  const box = await until(() => boxes().length > before && boxes().at(-1), 'the "ERROR!" box');
  r.badLevels = { title: box.textContent?.includes(str(TF_STR.error)), text: box.textContent?.includes(str(TF_STR.badLevels)), advancedStillOpen: !!f.advanced?.isOpen };
  click([...box.querySelectorAll<HTMLElement>('.uia-hit')].find((e) => /OK/.test(e.textContent ?? '')) ?? box.querySelector('.uia-hit'), 'OK');
  setLevels('1', '50');
  t = performance.now();
  click(av.node('button2')?.el, 'Find (advanced)');
  await until(() => !f.advanced?.isOpen, 'Advanced Find closed after its search', 3000);
  const bot = await until(() => !m.pending && results()?.querySelector<HTMLElement>('.tf-row[data-handle="SocialBot"]'), "SocialBot's row (80 93)", 8000);
  r.advanced = { search: { ...m.search }, rows: m.results!.length, row: bot.textContent?.replace(/\s+/g, ' ').trim() };

  // 4. Invite SocialBot from the list.
  click(bot, 'the SocialBot row');
  await until(() => m.selectedSeeker()?.handle === 'SocialBot' && !fv.node('Invite')?.el.classList.contains('off'), 'SocialBot selected, Invite enabled', 2000);
  t = performance.now();
  click(fv.node('Invite')?.el, 'Invite');
  const joined = await until(() => st.team && [...st.team.members.values()].includes('SocialBot') && st.team, 'SocialBot in the team', 10000);
  r.invite = { members: [...joined.members.values()] };
  click(fv.node('Close')?.el, 'Close');
  r.closed = !f.isOpen && !f.advanced?.isOpen;

  // Clean up: leave the team and dismiss the bot.
  team.leave();
  await until(() => !st.team, 'leaving the team', 8000).catch(() => null);
  chat('?socialbot off');
  await sleep(500);
  team.win?.show(false);
  log(`team find e2e: ${JSON.stringify(r)}`);
  const s = r.seek as any, bl = r.badLevels as any, a = r.advanced as any;
  const pass = s.on === str(TF_STR.seekOn) && s.off === str(TF_STR.seekOff) && s.highlighted && s.unhighlighted
    && bl.title && bl.text && bl.advancedStillOpen && a.search.min === 1 && a.search.max === 50 && a.rows >= 1 && r.closed === true;
  return { pass, ...r };
}
