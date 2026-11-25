/**
 * The loot window (Container.uia, `Container_BG`): opens on the server's 81 19 after a kill (or a reopened corpse,
 * 80 c7 … 05), lists the corpse's Information and items with names and icons from the GOB, "Take All" (81 1f) and
 * "Close" (81 1a). The server answers Take All with 80 e4 (Information), 5e / 69 (items into the bag) and 81 20
 * (what was claimed; items that did not fit stay on the corpse and in the list). The server has no single-item take
 * (docs/STAGE8-ITEMS.md, Server proposal). It is the HUD's one Container window: the missions module (../uia/missions.ts)
 * leaves its mission containers' 81 19 to it when it is present.
 */
import type { ModuleWindow, UiaModuleHost } from '../uia/modules';
import type { ItemsContext } from './context';
import { h } from '../dom';

export function buildLoot(host: UiaModuleHost, cx: ItemsContext) {
  const { core, model } = cx;
  const view = host.mount('loot', ['Container_BG']);
  if (!view) return undefined;
  const win: ModuleWindow = { ids: ['loot'], render: () => render(), onToggle: (open) => { if (!open && model.loot?.open) cx.send.lootClose(); } };
  view.onClick('Container_Button_TakeAll', () => cx.send.lootAll());
  view.onClick('Container_Button_Close', () => { cx.send.lootClose(); host.setVisible('loot', false); });
  let shownAt = 0;
  const list = view.content('Container_List', 'uia-list')!;
  if (!list.classList.contains('uia-noscrollbar')) view.bindScroll('Container_Slider', list);
  function render() {
    const l = model.loot;
    // Open when a new window arrives; close when the server closes it.
    if (l && l.open && l.at !== shownAt) { shownAt = l.at; host.setVisible('loot', true); }
    if (l && !l.open && host.isVisible('loot')) host.setVisible('loot', false);
    if (!host.isVisible('loot') || !l) return;
    // A mission container's own title (81 19's string id), else the client's "Loot".
    view!.text('Container_Title', (l.titleId ? host.str(l.titleId) : undefined) ?? host.str(0x0200006e) ?? 'Loot');
    list.innerHTML = '';
    if (l.info) list.append(h('div', { class: 'uia-row' }, host.txt(`${l.info.toLocaleString()} Information`, host.color('Text_Chat_System_Important', '#fd4'))));
    for (const it of l.items) {
      const n = core.named('item', it.goid);
      const ic = h('i', { class: 'uia-icon' });
      if (n.icon) ic.style.backgroundImage = `url("${n.icon}")`;
      const r = h('div', { class: 'uia-row', title: `${n.name}${n.description ? '\n' + n.description : ''}${it.mission ? '\n(mission item)' : ''}` }, ic, host.txt(n.name, host.color(it.mission ? 'Text_Chat_System_Important' : 'Text_Normal')));
      r.dataset.goid = String(it.goid);
      list.append(r);
    }
    if (!l.info && !l.items.length) list.append(host.line(l.taken.length || l.infoTaken ? 'Taken.' : 'Empty.', '', { color: host.color('Text_Disabled') }));
    view!.disabled('Container_Button_TakeAll', !l.info && !l.items.length);
  }
  return { win, render, view };
}
