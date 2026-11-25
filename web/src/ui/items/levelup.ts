/**
 * The Upgrade window (LevelUp.uia, `LevelUp_MainFrame`, title "Upgrade"), with its two tabs:
 *
 *  - **Abilities** ("Equipped Abilities"): the loaded abilities as LevelUpAbilityListItem.uia rows (icon, name, level,
 *    +/−). The right pane shows the selected one: old → new level, levels requested (LevelUp_PreviewLevelUp/Down),
 *    Wealth (Information) and Cost, and Accept sends `80 b7 <ability> <archive slot> <levels>` for every row with
 *    levels requested. The server answers 80 e7 / 80 e4 (Information) and 80 b8 (the new level), or a MODAL line and
 *    80 b8 with status 0x1800000c. Cost is computed as the server does (AbilityTraining.Step, net/items.ts
 *    upgradeCost) from the GOB's LevelingCost and UpgradeCostMultiplier; the ceiling is the level the experience
 *    reaches, 50, and the ability's AbilityLevelCap.
 *  - **Attributes**: the five attributes as rows with +/−, "Available Attribute Points" = level − 1 − points spent
 *    (margin 02's list, CharacterAttributes.CanRaise), each shown value capped at 30, and "Apply All" sends
 *    `80 b5` with every raise. 80 b6 confirms (new level = 8 + spent) or refuses after a MODAL line.
 *
 * The client places the Attributes page 176 px below the Abilities page in the layout and moves it up in code; so
 * does this window.
 */
import type { ModuleWindow, UiaModuleHost } from '../uia/modules';
import { renderUia } from '../uia/render';
import { ATTRIBUTES, ATTRIBUTE_CAP, upgradeCost, levelForExperience, isAbilityDescriptor } from '../../net/items';
import type { ItemsContext } from './context';
import { h } from '../dom';

/** Levels an ability can still gain: up to the experience level, 50 and its cap (AbilityTraining.Admit). */
export function upgradeCeiling(level: number, expLevel: number, cap: number) {
  return Math.max(0, Math.min(expLevel, 50, cap > 0 ? cap : 50) - level);
}

export function buildLevelUp(host: UiaModuleHost, cx: ItemsContext) {
  const { core, model } = cx;
  const { state, named } = core;
  const view = host.mount('levelup', ['LevelUp_MainFrame']);
  const itemLayout = host.layout('levelupItem');
  if (!view || !itemLayout) return undefined;
  let tab: 'abilities' | 'attributes' = 'abilities';
  let sel: number | null = null;
  const want = new Map<number, number>(); // ability → levels requested
  const raise = new Map<number, number>(); // attribute → points requested
  let sentAt = 0;
  const win: ModuleWindow = { ids: ['levelup'], render: () => render() };
  view.onClick('CUIButton-0', () => host.toggle('upgrade', false));
  view.onClick('Abilities_tab', () => { tab = 'abilities'; render(); });
  view.onClick('Attributes_tab', () => { tab = 'attributes'; render(); });
  // The attributes page sits below the abilities page in the layout: put it where the abilities page is.
  const absY = view.node('LevelUp_AbilitiesAnchorWindow')?.w.y ?? 124;
  view.rect('LevelUp_AttributesAnchorWindow', { y: absY });

  const archiveSlot = (id: number) => state.known.find((k) => k.id === id && isAbilityDescriptor(k.descriptor))?.slot;
  const levelOf = (id: number) => state.known.find((k) => k.id === id && isAbilityDescriptor(k.descriptor))?.level ?? [...state.loaded.values()].find((a) => a.id === id)?.level ?? 0;
  const ceiling = (id: number) => upgradeCeiling(levelOf(id), levelForExperience(state.exp, 1), cx.fieldsNow(id)?.['Ability/AbilityLevelCap'] ?? 0);
  const costOf = (id: number, n: number) => {
    const f = cx.fieldsNow(id);
    return f && n > 0 ? upgradeCost(levelOf(id), n, f['Ability/LevelingCost'] ?? 0, f['Ability/UpgradeCostMultiplier'] || 1) : 0;
  };
  const totalCost = () => [...want].reduce((t, [id, n]) => t + costOf(id, n), 0);
  const bump = (id: number, d: number) => { want.set(id, Math.max(0, Math.min(ceiling(id), (want.get(id) ?? 0) + d))); sel = id; render(); };
  view.onClick('LevelUp_PreviewLevelUp', () => { if (sel != null) bump(sel, 1); });
  view.onClick('LevelUp_PreviewLevelDown', () => { if (sel != null) bump(sel, -1); });
  view.onClick('LevelUp_ApplyUpgrade', () => {
    for (const [id, n] of want) { const slot = archiveSlot(id); if (n > 0 && slot != null) cx.send.upgrade(id, slot, n); }
    want.clear(); sentAt = performance.now(); render();
  });
  view.onClick('LevelUp_ApplyAttributes', () => {
    const r = [...raise].filter(([, p]) => p > 0).map(([attribute, points]) => ({ attribute, points }));
    if (r.length) cx.send.raise(r);
    raise.clear(); sentAt = performance.now(); render();
  });

  /** The list rows are LevelUpAbilityListItem.uia views: destroyed before a list is rebuilt (they own timers). */
  let rows: { destroy(): void }[] = [];
  const clearRows = () => { for (const r of rows) r.destroy(); rows = []; };
  function item(title: string, level: string, icon: string | undefined, selected: boolean, plus: () => void, minus: () => void, onclick: () => void, id: string) {
    const r = renderUia(itemLayout!, host.ctx, 'lvl-' + id);
    rows.push(r);
    r.el.classList.add('uia-listitem');
    if (selected) r.el.classList.add('sel');
    r.text('Label_Title', title);
    r.text('Label_Level', level);
    r.icon('Label_Icon', icon);
    r.onClick('Button_Plus', (e) => { e.stopPropagation(); plus(); });
    r.onClick('Button_Minus', (e) => { e.stopPropagation(); minus(); });
    r.el.addEventListener('click', onclick);
    r.el.dataset.row = id;
    return r.el;
  }

  function render() {
    if (!host.isVisible('levelup')) return;
    clearRows();
    view!.checked('Abilities_tab', tab === 'abilities');
    view!.checked('Attributes_tab', tab === 'attributes');
    view!.show('LevelUp_AbilitiesAnchorWindow', tab === 'abilities');
    view!.show('LevelUp_AttributesAnchorWindow', tab === 'attributes');
    const modal = model.modal[model.modal.length - 1];
    const refusal = modal && sentAt && modal.at >= sentAt && performance.now() - modal.at < 15000 ? modal.text : '';
    if (tab === 'abilities') {
      const list = view!.content('LevelUp_AbilityList', 'uia-list')!;
      const ids = [...new Set([...state.loaded.entries()].sort((a, b) => a[0] - b[0]).map(([, a]) => a.id))];
      if (sel == null || !ids.includes(sel)) sel = ids[0] ?? null;
      list.replaceChildren(...ids.map((id) => {
        const n = named('ability', id);
        const w = want.get(id) ?? 0;
        return item(n.name, w ? `${levelOf(id)}+${w}` : String(levelOf(id)), n.icon, sel === id, () => bump(id, 1), () => bump(id, -1), () => { sel = id; render(); }, 'a' + id);
      }));
      const n = sel != null ? named('ability', sel) : undefined;
      const lv = sel != null ? levelOf(sel) : 0, w = sel != null ? want.get(sel) ?? 0 : 0;
      view!.icon('LevelUp_ToUpgradeIcon', n?.icon);
      view!.text('LevelUp_OldLevel', sel != null ? String(lv) : '');
      view!.text('LevelUp_NewLevel', sel != null ? String(lv + w) : '');
      view!.text('LevelUp_LevelsRequested', String(w));
      const cost = totalCost();
      view!.text('LevelUp_InfoAvailable', state.info.toLocaleString());
      view!.text('LevelUp_InfoCost', cost.toLocaleString(), cost > state.info ? host.color('Text_Chat_System_Important', '#f84') : undefined);
      view!.disabled('LevelUp_ApplyUpgrade', !cost || cost > state.info);
      const b = view!.content('LevelUp_Bonuses', 'uia-list')!;
      b.innerHTML = '';
      const last = model.upgrades[model.upgrades.length - 1];
      if (refusal) b.append(host.line(refusal, '', { color: host.color('Text_Chat_System_Important', '#fd4') }));
      else if (last && sentAt && last.at >= sentAt) b.append(host.line(last.ok ? `${named('ability', last.ability).name} is now level ${last.level}.` : 'The upgrade was refused.', '', { color: host.color(last.ok ? 'Text_Equipped' : 'Text_Chat_System_Important', '#7f7') }));
      if (sel != null) b.append(host.line(`Can reach level ${lv + ceiling(sel)} now (character level ${levelForExperience(state.exp, 1)}).`, '', { color: host.color('Text_Disabled') }));
      if (n?.description) b.append(host.line(n.description));
    } else {
      const pool = model.attributePool();
      const pending = [...raise.values()].reduce((a, b) => a + b, 0);
      const left = pool.free - pending;
      view!.text('LevelUp_AttributePointsLeft', String(left));
      const list = view!.content('LevelUp_AttributeList', 'uia-list')!;
      list.replaceChildren(...ATTRIBUTES.map((a) => {
        const cur = state.attributes.get(a.id) ?? 0, p = raise.get(a.id) ?? 0;
        const plus = () => { if (left > 0 && cur + p < ATTRIBUTE_CAP) { raise.set(a.id, p + 1); render(); } };
        const minus = () => { if (p > 0) { raise.set(a.id, p - 1); render(); } };
        return item(a.name, p ? `${cur}+${p}` : String(cur), undefined, false, plus, minus, () => {}, 'attr' + a.id);
      }));
      const info = view!.content('LevelUp_AttributeInfo', 'uia-list')!;
      info.innerHTML = '';
      const last = model.attributeReplies[model.attributeReplies.length - 1];
      if (refusal) info.append(host.line(refusal, '', { color: host.color('Text_Chat_System_Important', '#fd4') }));
      else if (last && sentAt && last.at >= sentAt) info.append(host.line(last.ok ? `Raised: ${last.raised.map((r) => `${ATTRIBUTES.find((x) => x.id === r.attribute)?.name} (new level ${r.level})`).join(', ')}.` : 'The raise was refused.', '', { color: host.color(last.ok ? 'Text_Equipped' : 'Text_Chat_System_Important', '#7f7') }));
      info.append(host.line(`One point per level after the first: ${pool.total} at level ${levelForExperience(state.exp, 1)}, ${pool.spent} spent. Each attribute stops at ${ATTRIBUTE_CAP}.`, '', { color: host.color('Text_Disabled') }));
      view!.disabled('LevelUp_ApplyAttributes', pending === 0);
    }
  }
  return {
    win, render, view,
    open(id?: number, which: 'abilities' | 'attributes' = 'abilities') { tab = which; if (id != null) sel = id; host.toggle('upgrade', true); },
    request(id: number, levels: number) { want.set(id, levels); sel = id; render(); },
    requestRaise(attribute: number, points: number) { raise.set(attribute, points); render(); },
  };
}
