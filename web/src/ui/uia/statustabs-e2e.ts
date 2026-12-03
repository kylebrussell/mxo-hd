/**
 * play.html?e2e=statustabs: the Status window's tabs and its "Abilities" page (Status_Passive.uia, view 0x20;
 * ./status-passive.ts), as client.dll switches and fills them (0x620f1160, viewstatuspassive.cpp 0x620fb020):
 *  1. Status opens on Base (Status_Base.uia shown, the Base option lit); the Abilities option is enabled.
 *  2. Abilities (StBo) shows Status_Passive and hides Status_Base; the Abilities option is lit.
 *  3. The tree: Awakened (2, IsDiscipline) under its own node "Awakened Abilities" (0xb2000013, not Partial: it is
 *     loaded) in Text_List_Header, its row "Level: <level>" (0xb200004a); every loaded ability with a discipline is
 *     listed once, under its discipline; rank-2 abilities have no level text.
 *  4. A row's tooltip is the ability record in MouseText.uia (its name as MT_Title).
 *  5. Base (StBa) switches back; Upgrade (LUOp) opens the Upgrade window (LevelUp.uia).
 */
import type { Hud } from '../index';
import { abilities } from '../../combat/e2e-abilities';
import { statusPassiveGroups, disciplineOf, NO_DISCIPLINE, STATUS_PASSIVE_STR } from './status-passive';

export interface StatusTabsE2eOptions { hud: Hud; log(s: string): void }

const AWAKENED = 2;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 12000, step = 50): Promise<T> {
  const end = performance.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() > end) throw new Error('timed out waiting for ' + what);
    await sleep(step);
  }
}
const shown = (sel: string) => { const e = q(sel); return !!e && !e.closest('.uia-hidden') && e.getBoundingClientRect().width > 0; };
const click = (sel: string) => q(sel)?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
const mtTitle = () => q('[data-mousetext="1"] [data-name="MT_Title"] .uia-text')?.dataset.src ?? '';
const mtVisible = () => { const f = q('[data-mousetext="1"]'); return !!f && f.style.display !== 'none'; };

export async function statusTabsE2e(o: StatusTabsE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const ab = abilities(hud);
  const out: Record<string, unknown> = {};
  let loadedHere: number[] = [];
  try {
    await until(() => !!q('[data-name="Tab_Button_Options"]') && st.known.length > 0, 'HUD mounted', 25000);
    await hud.data.ready;
    if (!ab.loadedIds().has(AWAKENED)) {
      const failed = await ab.load([AWAKENED]);
      if (failed.length) throw new Error('failed to load Awakened');
      loadedHere = [AWAKENED];
    }
    // 1. Base first
    hud.toggle('character', true);
    await until(() => shown('[data-name="StatusBase_HandleText"]'), 'Status Base page', 8000);
    const opt = (n: number) => q(`[data-layout="statusCommon"] [data-name="CUIOption-${n}"]`);
    out.base = { basePage: shown('[data-name="StatusBase_HandleText"]'), passivePage: shown('[data-name="StatusPassive_AbilityTree"]'),
      baseLit: !!opt(1)?.classList.contains('on'), abilitiesEnabled: !opt(4)?.classList.contains('off') };
    const b = out.base as Record<string, boolean>;
    b.pass = b.basePage && !b.passivePage && b.baseLit && b.abilitiesEnabled;

    // 2. Abilities page
    click('[data-layout="statusCommon"] [data-name="CUIOption-4"]');
    await until(() => shown('[data-name="StatusPassive_AbilityTree"]'), 'Status Abilities page', 5000);
    await until(() => q(`.uia-sp-row[data-ability="${AWAKENED}"]`), 'Awakened row', 8000);
    out.tab = { passivePage: shown('[data-name="StatusPassive_AbilityTree"]'), basePage: shown('[data-name="StatusBase_HandleText"]'), abilitiesLit: !!opt(4)?.classList.contains('on'), baseLit: !!opt(1)?.classList.contains('on') };
    const t = out.tab as Record<string, boolean>;
    t.pass = t.passivePage && !t.basePage && t.abilitiesLit && !t.baseLit;

    // 3. the tree against the record built from the same loaded list and GOB fields
    const loaded = [...st.loaded.entries()].sort((a, b) => a[0] - b[0]).map(([, a]) => a);
    const fields = new Map<number, Record<string, number>>();
    for (const a of loaded) fields.set(a.id, await hud.data.abilityFields(a.id));
    const name = async (id: number) => (await hud.data.ability(id)).name;
    const names = new Map<number, string>();
    for (const a of loaded) { names.set(a.id, await name(a.id)); const d = disciplineOf(a.id, fields.get(a.id)); if (d !== NO_DISCIPLINE && !names.has(d)) names.set(d, await name(d)); }
    const want = statusPassiveGroups(loaded, { fields: (id) => fields.get(id), name: (id) => names.get(id) ?? '', str: (id) => hud.data.str(id) });
    await until(() => document.querySelectorAll('.uia-sp-row').length === want.reduce((n, g) => n + g.rows.length, 0), 'every listed row', 8000);
    // names resolve after the first draw (the page redraws with them)
    const wantLabels = JSON.stringify(want.map((g) => g.label));
    await until(() => JSON.stringify([...document.querySelectorAll<HTMLElement>('.uia-sp-node')].map((e) => e.dataset.label)) === wantLabels, 'node labels with names', 8000).catch(() => null);
    const nodes = [...document.querySelectorAll<HTMLElement>('.uia-sp-node')].map((e) => ({ discipline: Number(e.dataset.discipline), label: e.dataset.label, partial: e.dataset.partial === '1', color: e.dataset.color }));
    const rows = [...document.querySelectorAll<HTMLElement>('.uia-sp-row')].map((e) => ({ id: Number(e.dataset.ability), level: e.dataset.levelText ?? '', rank2: e.dataset.rank2 === '1' }));
    const awNode = nodes.find((n) => n.discipline === AWAKENED);
    const awRow = rows.find((r) => r.id === AWAKENED);
    const awLevel = st.loaded.size ? [...st.loaded.values()].find((a) => a.id === AWAKENED)!.level : 0;
    const fullLabel = (hud.data.str(STATUS_PASSIVE_STR.full) ?? '%s Abilities').replace('%s', names.get(AWAKENED) ?? '');
    const levelText = (hud.data.str(STATUS_PASSIVE_STR.level) ?? 'Level: %I').replace(/%I/, String(awLevel & 0x3ff));
    out.tree = { nodes, rows: rows.slice(0, 20), want: want.map((g) => ({ discipline: g.discipline, label: g.label, rows: g.rows.map((r) => r.id) })),
      awNode, awRow, fullLabel, levelText };
    const tr = out.tree as Record<string, unknown>;
    tr.pass = !!awNode && awNode.label === fullLabel && !awNode.partial && !!awRow && awRow.level === levelText
      && JSON.stringify(nodes.map((n) => n.discipline)) === JSON.stringify(want.map((g) => g.discipline))
      && JSON.stringify(rows.map((r) => r.id)) === JSON.stringify(want.flatMap((g) => g.rows.map((r) => r.id)))
      && rows.every((r) => (r.rank2 ? r.level === '' : /\d/.test(r.level)));

    // 4. tooltip
    const rowEl = q(`.uia-sp-row[data-ability="${AWAKENED}"]`)!;
    const rr = rowEl.getBoundingClientRect();
    rowEl.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, clientX: rr.left + 10, clientY: rr.top + 10 }));
    await until(() => mtVisible() && mtTitle() === names.get(AWAKENED), 'row tooltip', 3000, 20);
    out.tooltip = { title: mtTitle(), pass: mtTitle() === names.get(AWAKENED) };
    rowEl.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: null }));

    // 5. Base again, then Upgrade
    click('[data-layout="statusCommon"] [data-name="CUIOption-1"]');
    await until(() => shown('[data-name="StatusBase_HandleText"]') && !shown('[data-name="StatusPassive_AbilityTree"]'), 'back to Base', 5000);
    click('[data-layout="statusCommon"] [data-name="CUIButton-0"]');
    await until(() => shown('[data-name="LevelUp_MainFrame"]'), 'Upgrade window', 5000);
    out.back = { base: true, upgrade: shown('[data-name="LevelUp_MainFrame"]'), pass: true };

    const parts = [out.base, out.tab, out.tree, out.tooltip, out.back] as { pass: boolean }[];
    out.pass = parts.every((p) => p.pass);
  } catch (e) {
    out.pass = false;
    out.error = e instanceof Error ? e.message : String(e);
  } finally {
    (window as unknown as { mxoItems?: { toggle(n: string, o?: boolean): void } }).mxoItems?.toggle('upgrade', false);
    hud.toggle('character', false);
    if (loadedHere.length) { try { await ab.unload(loadedHere); } catch { /* best effort */ } }
  }
  (window as unknown as { __mxoE2e?: unknown }).__mxoE2e = out;
  log('E2E statustabs: ' + JSON.stringify(out));
  return out;
}
