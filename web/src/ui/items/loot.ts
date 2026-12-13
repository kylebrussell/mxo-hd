/**
 * The loot window (Container.uia, `Container_BG`): opens on the server's 81 19 after a kill (or a reopened corpse,
 * 80 c7 … 05), lists the corpse's Information and items with names and icons from the GOB, "Take All" (81 1f) and
 * "Close" (81 1a). The server answers Take All with 80 e4 (Information), 5e / 69 (items into the bag) and 81 20
 * (what was claimed; items that did not fit stay on the corpse and in the list). Each row also has a Take button
 * (and double-click): 81 1b for that row (mxo-hd PR 1189), answered by the same 81 20; the mission row sends its 0x08
 * flag. The stock 7.6005 client never sends 81 1b (it has Take All only), so this is a web-client extra over a server
 * route only non-stock clients use; Take All stays the faithful default. It is the HUD's one Container window: the missions module (../uia/missions.ts)
 * leaves its mission containers' 81 19 to it when it is present.
 */
import type { ModuleWindow, UiaModuleHost } from '../uia/modules';
import { itemMouseText } from './item-mousetext';
import { setMouseText } from '../uia/mouse-text';
import type { ItemsContext } from './context';
import type { InfoPanelWindow } from './info-panel';
import type { PopupMenuEntry } from './split-window';
import { buildDetailsOnlyMenu } from './item-menu';
import { h } from '../dom';
import { putByDrop } from '../parity/give-to-npc';
import { missionsOf } from '../../game/missions';

export function buildLoot(
  host: UiaModuleHost,
  cx: ItemsContext,
  infoPanel?: InfoPanelWindow,
  openMenu?: (entries: PopupMenuEntry[], at?: { x: number; y: number }) => boolean,
) {
  const { core, model } = cx;
  const view = host.mount('loot', ['Container_BG']);
  if (!view) return undefined;
  const win: ModuleWindow = { ids: ['loot'], render: () => render(), onToggle: (open) => { if (!open && model.loot?.open) cx.send.lootClose(); } };
  view.onClick('Container_Button_TakeAll', () => cx.send.lootAll());
  view.onClick('Container_Button_Close', () => { cx.send.lootClose(); host.setVisible('loot', false); });
  // [parity] #27 a bag item dropped on the window: 81 21 <slot> when it is this container's mission item (../parity/give-to-npc.ts)
  const bg = view.node('Container_BG')?.el;
  if (bg) {
    const DRAG_SLOT = 'application/x-mxo-slot'; // ./inventory.ts
    bg.addEventListener('dragover', (e) => { if (model.loot?.open && e.dataTransfer?.types.includes(DRAG_SLOT)) e.preventDefault(); });
    bg.addEventListener('drop', (e) => {
      if (!e.dataTransfer?.types.includes(DRAG_SLOT)) return;
      e.preventDefault();
      const slot = Number(e.dataTransfer.getData(DRAG_SLOT));
      const l = model.loot;
      if (!l?.open || !Number.isInteger(slot) || !core.state.inventory.has(slot)) return;
      putByDrop(slot, l.listId, missionsOf(core.client).active?.items.get(slot), (b) => { if (core.client.open) core.client.rpc(b); });
    });
  }
  let shownAt = 0;
  const list = view.content('Container_List', 'uia-list')!;
  if (!list.classList.contains('uia-noscrollbar')) view.bindScroll('Container_Slider', list);
  function render() {
    const l = model.loot;
    // Open when a new window arrives; close when the server closes it.
    if (l && l.open && l.at !== shownAt) { shownAt = l.at; host.setVisible('loot', true); }
    if (l && !l.open && host.isVisible('loot')) host.setVisible('loot', false);
    if (!host.isVisible('loot') || !l) return;
    if (l.open && !l.info && !l.items.length && (l.infoTaken || l.taken.length)) {
      cx.send.lootClose();
      return;
    }
    // A mission container's own title (81 19's string id), else the client's "Loot".
    view!.text('Container_Title', (l.titleId ? host.str(l.titleId) : undefined) ?? host.str(0x0200006e) ?? 'Loot');
    list.innerHTML = '';
    if (l.info) list.append(h('div', { class: 'uia-row' }, host.txt(`${l.info.toLocaleString()} Information`, host.color('Text_Chat_System_Important', '#fd4'))));
    for (const it of l.items) {
      const n = core.named('item', it.goid);
      const ic = h('i', { class: 'uia-icon' });
      if (n.icon) ic.style.backgroundImage = `url("${n.icon}")`;
      // Take one row (81 1b): its button, or a double-click on the row. Not a stock-client action (see the header).
      const take = host.button(host.str(0x0100001b) ?? 'Take', () => cx.send.lootOne(it), 44, 18);
      take.classList.add('uia-loot-take');
      const r = h('div', { class: 'uia-row uia-loot-row', title: `${n.name}${n.description ? '\n' + n.description : ''}${it.mission ? '\n(mission item)' : ''}\ndouble-click: take`, ondblclick: () => cx.send.lootOne(it) },
        ic, host.txt(n.name, host.color(it.mission ? 'Text_Chat_System_Important' : 'Text_Normal')), take);
      r.dataset.goid = String(it.goid);
      if (it.mission) r.dataset.mission = '1';
      // MouseText.uia: the stock item record (viewcontainer.cpp 0x620852e1 -> FormatTooltip 0x621eea70)
      setMouseText(r, itemMouseText({ name: n.name, icon: n.icon, fields: cx.itemFieldsNow(it.goid), count: 1,
        deps: { str: (id) => host.str(id), abilityName: (id) => core.named('ability', id).name } }));
      r.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const entries = buildDetailsOnlyMenu().map((spec) => ({
          action: spec.action,
          fourcc: spec.fourcc,
          text: host.str(spec.stringId) ?? spec.fallback,
          onClick: () => { void infoPanel?.openItem(it.goid); },
        }));
        if (!openMenu?.(entries, { x: e.clientX, y: e.clientY })) {
          void infoPanel?.openItem(it.goid);
        }
      });
      list.append(r);
    }
    if (!l.info && !l.items.length) list.append(host.line(l.taken.length || l.infoTaken ? 'Taken.' : 'Empty.', '', { color: host.color('Text_Disabled') }));
    view!.disabled('Container_Button_TakeAll', !l.info && !l.items.length);
  }
  return { win, render, view };
}
