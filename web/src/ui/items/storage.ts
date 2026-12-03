/**
 * Central storage (LoadingArea_CentralStorage_Items.uia, `Tan`): the code stored on the account (margin 07 entries
 * `0x84000000 | goid << 7 | count - 1`, then 5e / 5f / 69 00 with the storage flag) beside the bag. Click a bag item to
 * deposit it (`62 <bag> 6b 01`), click a stored entry to withdraw it to the first free bag slot (`62 <storage> <bag> 00`).
 * The server keeps central storage in the Loading Area only (CentralStorageHandler): elsewhere it refuses with
 * InvalidTransaction and a SYSTEM line, which the window shows. Only code and fragments can be stored.
 */
import type { ModuleWindow, UiaModuleHost } from '../uia/modules';
import { BAGS, bagSlots, AUTO_SLOT, STORAGE_STATUS } from '../../net/items';
import type { ItemsContext } from './context';
import { h } from '../dom';
import { itemMouseText } from './item-mousetext';
import { setMouseText } from '../uia/mouse-text';

export function buildStorage(host: UiaModuleHost, cx: ItemsContext) {
  const { core, model } = cx;
  const { state, named } = core;
  const view = host.mount('storage', ['Tan']);
  if (!view) return undefined;
  let bag = 0, sentAt = 0;
  const win: ModuleWindow = { ids: ['storage'], render: () => render() };
  for (let b = 1; b <= BAGS; b++) view.onClick('CS_Option_Inv_Bag' + b, () => { bag = b - 1; render(); });
  const close = host.button('Close', () => host.toggle('storage', false), 80, 22);
  close.style.position = 'absolute'; close.style.right = '24px'; close.style.bottom = '14px';
  view.node('Frame')?.el.append(close);
  const freeBag = () => { for (let s = 1; s <= 96; s++) if (!state.inventory.has(s)) return s; return 0; };
  const icon = (url?: string) => { const i = h('i', { class: 'uia-icon' }); if (url) i.style.backgroundImage = `url("${url}")`; return i; };
  function render() {
    if (!host.isVisible('storage')) return;
    for (let b = 1; b <= BAGS; b++) view!.checked('CS_Option_Inv_Bag' + b, b - 1 === bag);
    const code = view!.content('CS_List_Items_Code', 'uia-list')!;
    if (!code.classList.contains('uia-noscrollbar')) view!.bindScroll('CS_Slider_Items_Code', code);
    code.innerHTML = '';
    for (const e of [...model.storage.values()].sort((a, b) => a.slot - b.slot)) {
      const n = named('item', e.goid);
      code.append(h('div', { class: 'uia-row', title: 'Click: withdraw to the bag', onclick: () => { const to = freeBag(); if (to) { sentAt = performance.now(); cx.send.storage(e.slot, to, false); } } },
        icon(n.icon), host.txt(n.name), host.txt('×' + e.count, host.color('Text_Disabled'))));
    }
    if (!model.storage.size) code.append(host.line('Nothing stored.', '', { color: host.color('Text_Disabled') }));
    const inv = view!.content('CS_List_Items_Inv', 'uia-grid')!;
    inv.innerHTML = '';
    for (const s of bagSlots(bag)) {
      const it = state.inventory.get(s);
      const c = h('div', { class: 'uia-cell' });
      if (it) {
        const n = named('item', it.goid);
        c.title = `${n.name}${it.count > 1 ? ' ×' + it.count : ''}\nClick: deposit`;
        // MouseText.uia: the stock item record (FormatTooltip 0x621eea70)
        setMouseText(c, itemMouseText({ name: n.name, icon: n.icon, fields: cx.itemFieldsNow(it.goid), count: it.count, purityByte: it.purity,
          deps: { str: (id) => host.str(id), abilityName: (id) => named('ability', id).name } }));
        if (n.icon) c.style.backgroundImage = `url("${n.icon}")`;
        if (it.count > 1) { const t = host.txt(String(it.count), '#fff', 1); t.classList.add('uia-count'); c.append(t); }
        c.addEventListener('click', () => { sentAt = performance.now(); cx.send.storage(s, AUTO_SLOT, true); });
      }
      inv.append(c);
    }
    view!.text('CS_Text_Items_Inv_InfoAvailible', state.info.toLocaleString());
    view!.text('CS_Text_Items_Inv_InfoCost', '0');
    // The server's answer to the last move: 81 18 with a refusal status (e.g. outside the Loading Area), or a SYSTEM line.
    const warn = { color: host.color('Text_Chat_System_Important', '#fd4') };
    const st = model.storageStatus[model.storageStatus.length - 1];
    if (st && st.status && sentAt && st.at >= sentAt && performance.now() - st.at < 15000) code.prepend(host.line(STORAGE_STATUS[st.status] ?? `Refused (status 0x${st.status.toString(16)}).`, '', warn));
    const last = [...state.chat].reverse().find((c) => c.line.kind === 'system' && !c.mine);
    if (last && sentAt && last.at >= sentAt && performance.now() - last.at < 15000) code.prepend(host.line(last.line.text, '', warn));
  }
  return { win, render, view };
}
