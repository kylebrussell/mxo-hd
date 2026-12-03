/**
 * The abilities window (InGame_Abilities.uia, `Frame`): the archive (every ability the character owns, margin 07
 * rows that are abilities) and the loadout (margin 06, then 80 b2 / 80 b3), with the memory meter the client draws
 * at the bottom (`CS_Progress_Abilities_Active`, `CS_MemCost_Numeric_Status`).
 *
 * Memory follows the server's rules (AbilityMemory.cs): capacity by the level the experience reaches
 * (net/items.ts MEMORY_CAPACITY, 16 … 100), cost = the GOB's `Ability/InventoryMemCost` summed over distinct loaded
 * abilities. A load that would not fit is still sent: the server's answer (80 b2, or its MODAL refusal "The requested
 * abilities exceed your memory capacity." / "character level is too low" / prerequisites) is what the window shows.
 *
 * Tabs: "Abilities" lists the archive, "Ability Tree" groups it by discipline (Ability/DisciplineBelongsTo). The
 * description pane shows the GOB's text and numbers; its level-up button opens the Upgrade window (LevelUp.uia).
 */
import type { ModuleWindow, UiaModuleHost } from '../uia/modules';
import { isAbilityDescriptor, memoryCapacity, levelForExperience } from '../../net/items';
import { abilityId } from '../../net/margin';
import { prerequisites } from '../install/gob-fields';
import type { ItemsContext } from './context';
import type { InfoPanelWindow } from './info-panel';
import type { PopupMenuEntry } from './split-window';
import { buildDetailsOnlyMenu } from './item-menu';
import { h } from '../dom';

export interface AbilityRow { id: number; level: number; slot: number; loaded: boolean; loadedSlot?: number }

/** The archive as the window lists it: one row per ability (the margin can repeat ids), loaded ones marked. */
export function archive(known: { slot: number; descriptor: number; id: number; level: number }[], loaded: Map<number, { id: number; level: number }>): AbilityRow[] {
  const loadedBy = new Map([...loaded.entries()].map(([slot, a]) => [a.id, slot]));
  const seen = new Set<number>();
  const out: AbilityRow[] = [];
  for (const k of known) {
    if (!isAbilityDescriptor(k.descriptor) || seen.has(k.id)) continue;
    seen.add(k.id);
    const ls = loadedBy.get(k.id);
    out.push({ id: k.id, level: k.level, slot: k.slot, loaded: ls != null, loadedSlot: ls });
  }
  return out;
}

/** Memory used by the loadout: distinct loaded abilities' costs (undefined while some costs are still loading). */
export function memoryUsed(loaded: Map<number, { id: number }>, cost: (id: number) => number | undefined): number | undefined {
  let used = 0;
  for (const id of new Set([...loaded.values()].map((a) => a.id))) { const c = cost(id); if (c === undefined) return undefined; used += c; }
  return used;
}

export function buildAbilities(
  host: UiaModuleHost,
  cx: ItemsContext,
  openUpgrade: (id: number) => void,
  infoPanel?: InfoPanelWindow,
  openMenu?: (entries: PopupMenuEntry[], at?: { x: number; y: number }) => boolean,
) {
  const { core } = cx;
  const { state, named, send } = core;
  const view = host.mount('abilities', ['Frame', 'CUIWindow-14', 'Button_Close', 'CUIStaticText-0']);
  if (!view) return undefined;
  let sel: number | null = null, tree = false, lastAsk = 0;
  const win: ModuleWindow = { ids: ['abilities'], render: () => render() };
  for (const n of ['Button_Close', 'close']) view.onClick(n, () => host.toggle('abilities', false));
  view.onClick('CS_Abilities_Option_List', () => { tree = false; render(); });
  view.onClick('CS_Abilities_Option_Tree', () => { tree = true; render(); });
  view.onClick('CS_Abilities_Description_LevelUpButton', () => { if (sel != null) openUpgrade(sel); });
  view.show('CS_Abilities_MiniTreeFrame', false);
  view.show('CS_Dsc_Button_Back', false);
  view.text('CUIStaticText-0', host.core.data.str(0x60000031) ?? 'Abilities');
  const lb = view.node('CS_Abilities_Description_LevelUpButton');
  if (lb) lb.el.title = 'Upgrade this ability (Upgrade window)';

  const cost = (id: number) => cx.fieldsNow(id)?.['Ability/InventoryMemCost'];
  /**
   * Load: the ability and every owned prerequisite it needs that isn't loaded, in one 80 ae (the server auto-qualifies
   * archived parents in the same batch: AbilityLoadQualification). Unload: just that ability.
   */
  async function load(r: AbilityRow) {
    lastAsk = performance.now();
    if (r.loaded) { cx.send.unloadBatch([...state.loaded].filter(([, a]) => a.id === r.id).map(([slot]) => ({ slot, id: r.id }))); return; }
    const owned = new Map(archive(state.known, state.loaded).map((x) => [x.id, x]));
    const batch = new Map<number, { slot: number; id: number; level: number }>([[r.id, { slot: r.slot, id: r.id, level: r.level }]]);
    const missing: string[] = [];
    const visit = async (id: number, depth: number) => {
      if (depth > 8) return;
      for (const [req, lvl] of prerequisites(await cx.fields(id)).abilities) {
        const o = owned.get(req);
        if (o?.loaded || batch.has(req)) continue;
        if (!o) { missing.push(`${named('ability', req).name} ${lvl}`); continue; }
        batch.set(req, { slot: o.slot, id: req, level: o.level });
        await visit(req, depth + 1);
      }
    };
    await visit(r.id, 0);
    if (missing.length) cx.notice = { text: `Needs ${missing.join(', ')} (not owned).`, until: performance.now() + 8000 };
    cx.send.loadBatch([...batch.values()]);
  }

  function row(r: AbilityRow) {
    const n = named('ability', r.id);
    const el = h('div', { class: 'uia-row' + (sel === r.id ? ' sel' : ''), onclick: () => { sel = r.id; render(); } });
    el.dataset.ability = String(r.id);
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      sel = r.id;
      render();
      const entries = buildDetailsOnlyMenu().map((spec) => ({
        action: spec.action,
        fourcc: spec.fourcc,
        text: host.str(spec.stringId) ?? spec.fallback,
        onClick: () => { void infoPanel?.openAbility(r.id, { level: r.level }); },
      }));
      if (!openMenu?.(entries, { x: e.clientX, y: e.clientY })) {
        void infoPanel?.openAbility(r.id, { level: r.level });
      }
    });
    const ic = h('i', { class: 'uia-icon' });
    if (n.icon) ic.style.backgroundImage = `url("${n.icon}")`;
    ic.addEventListener('dblclick', () => send.cast(r.id));
    const nm = host.txt(n.name, host.color(r.loaded ? 'Text_Equipped' : 'Text_Normal', r.loaded ? '#7f7' : '#fff'));
    nm.style.flex = '1';
    const c = cost(r.id);
    el.append(ic, nm, host.txt(`${c ?? '…'} MB`, host.color('Text_Disabled')), host.txt(`Lv ${r.level}`, host.color('Text_Disabled')),
      host.button(r.loaded ? 'Unload' : 'Load', () => load(r), 52, 18));
    return el;
  }

  let key = '';
  function render() {
    if (!host.isVisible('abilities')) return;
    const rows = archive(state.known, state.loaded);
    const level = levelForExperience(state.exp, 1);
    const cap = memoryCapacity(level);
    const used = memoryUsed(state.loaded, cost);
    view!.checked('CS_Abilities_Option_List', !tree);
    view!.checked('CS_Abilities_Option_Tree', tree);
    view!.text('CS_Abilities_Discipline_Label', `${rows.length} owned · ${state.loaded.size} loaded`);
    view!.progress('CS_Progress_Abilities_Active', used !== undefined ? used / cap : 0);
    const over = used !== undefined && used > cap;
    view!.text('CS_MemCost_Numeric_Status', `Memory ${used ?? '…'} / ${cap}  (level ${level})`, over ? host.color('Text_Chat_System_Important', '#f84') : undefined);
    const k = `${tree}|${sel}|${rows.map((r) => `${r.id}:${r.level}:${r.loaded}:${cost(r.id) ?? ''}`).join(',')}|${named('ability', rows[0]?.id ?? 0).icon ? 1 : 0}`;
    const list = view!.content('CS_Abilities_Discipline_BG', 'uia-list uia-ablist')!;
    if (k !== key) {
      key = k;
      const top = list.scrollTop;
      list.innerHTML = '';
      if (!tree) for (const r of rows) list.append(row(r));
      else {
        const groups = new Map<number, AbilityRow[]>();
        for (const r of rows) { const d = cx.fieldsNow(r.id)?.['Ability/DisciplineBelongsTo'] ?? 0; const id = d ? abilityId(d) : 0; groups.set(id, [...(groups.get(id) ?? []), r]); }
        for (const [d, rs] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
          list.append(h('div', { class: 'uia-opt-head' }, host.txt(d ? named('ability', d).name : 'Other', host.color('Status_Headers', '#9cf'), 2)));
          for (const r of rs) list.append(row(r));
        }
      }
      list.scrollTop = top;
    }
    // Description pane.
    const r = sel != null ? rows.find((x) => x.id === sel) : undefined;
    const n = r ? named('ability', r.id) : undefined;
    const f = r ? cx.fieldsNow(r.id) : undefined;
    view!.text('CS_Abilities_Description_Name', n?.name ?? 'Select an ability');
    view!.text('CS_Abilities_Description_Level', r ? String(r.level) : '');
    view!.text('CS_Abilities_Description_Info', r ? (r.loaded ? 'Loaded' : 'In the archive') : '');
    view!.text('CS_Abilities_Description_Cost', f ? `Memory ${f['Ability/InventoryMemCost'] ?? 0} · IS ${f['Ability/AbilityInnerStrengthCost'] ?? 0}` : '');
    view!.icon('CS_Abilities_Description_Icon', n?.icon);
    view!.disabled('CS_Abilities_Description_LevelUpButton', !r);
    const d = view!.content('CS_Abilities_Description_List', 'uia-list')!;
    if (!d.classList.contains('uia-noscrollbar')) view!.bindScroll('CS_Abilities_Description_Slider', d);
    d.innerHTML = '';
    // The server's last MODAL answer to a load or unload (its refusal text), shown for a while.
    const modal = cx.model.modal[cx.model.modal.length - 1];
    if (modal && lastAsk && modal.at >= lastAsk && performance.now() - modal.at < 15000) d.append(host.line(modal.text, '', { color: host.color('Text_Chat_System_Important', '#fd4') }));
    if (cx.notice && cx.notice.until > performance.now()) d.append(host.line(cx.notice.text, '', { color: host.color('Text_Chat_System_Important', '#fd4') }));
    if (n?.description) d.append(host.line(n.description));
    if (f) {
      const cap = f['Ability/AbilityLevelCap'], recast = f['Ability/RecastTime'];
      const pre = prerequisites(f);
      const needs = [...pre.abilities].map(([id, lvl]) => `${named('ability', id).name} ${lvl}`);
      d.append(host.line(`Level cap ${cap || 50}${recast ? ` · recast ${recast} s` : ''}${pre.charLevel ? ` · character level ${pre.charLevel}` : ''}${needs.length ? ` · needs ${needs.join(', ')}` : ''}`, '', { color: host.color('Text_Disabled') }));
    }
    if (r) d.append(h('div', { class: 'uia-opt-row' }, host.button(r.loaded ? 'Unload' : 'Load', () => load(r), 60, 20), host.button('Use', () => send.cast(r.id), 60, 20), host.button('Upgrade', () => openUpgrade(r.id), 60, 20)));
  }
  return {
    win, render, view, select: (id: number) => { sel = id; render(); },
    /** Loads or unloads by id, as the window's button does. */
    toggleLoad: (id: number) => { const r = archive(state.known, state.loaded).find((x) => x.id === id); return r ? load(r) : Promise.resolve(); },
  };
}
