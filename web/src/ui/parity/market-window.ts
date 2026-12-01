/**
 * The marketplace in the stock layouts: InGame_MarketplaceCommon.uia (the frame: Possessions, Personal Information,
 * Close) with LoadingArea_CentralStorage_Marketplace_Buy.uia or …_Sell.uia drawn in its Image_Placeholder, as the
 * client swaps them, and Marketplace_Sell_Dialog.uia to price an item.
 *  - Buying: the category tree (icon rows; Back goes up), then a leaf's listings with their price and Buy (yours:
 *    De-list), More for the next page, Refresh, and the sort options (name, level, stability, organization, price;
 *    up / down).
 *  - Selling: your listings with De-list.
 *  - Possessions: your bag; a click opens the Sell dialog ("Enter Selling Price:", the listing fee, Accept / Cancel).
 */
import type { UiaLayout } from '../../formats/uia';
import type { InventoryEntry } from '../../net/margin';
import * as K from '../../net/market';
import { Win, colorOf, row, writeText, type WinHost } from '../s8social/win';
import { layoutTextures, renderUia, type UiaView } from '../uia/render';
import type { Named } from '../data';
import type { MarketModel, MarketSort } from './market-model';
import { leafOf, type MarketCategory } from './market-categories';

export const MARKET_LAYOUTS = {
  frame: { rid: 0xb200003f, root: 'Frame' },
  buy: { rid: 0x2800116e, root: 'MP_MainFrame' },
  sell: { rid: 0x2800116f, root: 'MP_MainFrame' },
  dialog: { rid: 0x02000054, root: 'Image_BG' },
} as const;

export interface MarketWindowDeps {
  layout(k: keyof typeof MARKET_LAYOUTS): Promise<UiaLayout | null>;
  named(goid: number): Named;
  bag(): InventoryEntry[];
  info(): number;
  category(goid: number): Promise<number>;
  icon(rid: number): Promise<string | undefined>;
}

function listOf(v: UiaView, list: string, slider: string): HTMLElement {
  const el = v.content(list, 'uia-list s8-list')!;
  if (!el.dataset.bound) { el.dataset.bound = '1'; v.bindScroll(slider, el); }
  return el;
}

export class MarketWindow {
  win: Win | null = null;
  buy: UiaView | null = null;
  sell: UiaView | null = null;
  dialog: Win | null = null;
  /** The bag slot being priced in the Sell dialog, and its category. */
  pricing: { slot: number; goid: number; category: number } | null = null;
  private icons = new Map<number, string>();
  constructor(private host: WinHost, private m: MarketModel, private d: MarketWindowDeps) {}

  get isOpen() { return !!this.win?.isOpen; }

  private async nested(k: 'buy' | 'sell'): Promise<UiaView | null> {
    const have = k === 'buy' ? this.buy : this.sell;
    if (have) return have;
    const l = await this.d.layout(k);
    if (!l || !this.win) return null;
    const ctx = this.host.ctx();
    await ctx.art.preload(layoutTextures(l)).catch(() => {});
    const v = renderUia(l, ctx, 's8-market-' + k, [MARKET_LAYOUTS[k].root]);
    const frame = this.win.view.box;
    Object.assign(v.el.style, { position: 'absolute', left: v.box.x - frame.x + 'px', top: v.box.y - frame.y + 'px' });
    this.win.view.el.append(v.el);
    v.onClick('MP_Option_Buy', () => { this.m.setTab('buy'); void this.sync(); });
    v.onClick('MP_Option_Sell', () => { this.m.setTab('sell'); void this.sync(); });
    v.onClick('MP_Button_Back', () => this.m.back());
    v.onClick('MP_Button_Refresh', () => this.m.refresh());
    v.onClick('MP_Button_More', () => this.m.nextPage());
    const sorts: [string, MarketSort][] = [['MP_Option_Name', 'name'], ['MP_Option_Level', 'level'], ['MP_Option_Stability', 'stability'], ['MP_Option_Organization', 'org'], ['MP_Option_Price', 'price'], ['MP_Option_Time', 'time']];
    for (const [n, key] of sorts) if (v.has(n)) v.onClick(n, () => { this.m.sort = { ...this.m.sort, key }; this.render(); });
    v.onClick('MP_Option_Sort_Up', () => { this.m.sort = { ...this.m.sort, desc: false }; this.render(); });
    v.onClick('MP_Option_Sort_Down', () => { this.m.sort = { ...this.m.sort, desc: true }; this.render(); });
    if (k === 'buy') this.buy = v; else this.sell = v;
    return v;
  }

  async open() {
    if (!this.win) {
      const l = await this.d.layout('frame');
      if (!l) { this.host.hud.state.sys('The Marketplace layouts are not available in this install.'); return; }
      const w = (this.win = new Win(this.host, 'market', l, [MARKET_LAYOUTS.frame.root]));
      for (const b of ['close', 'Button_Close']) w.view.onClick(b, () => this.close());
      w.view.show('CS_List_Items_Code_Show', false); // Possessions shows the bag (the stock list also offers Central Storage)
    }
    this.win.show(true);
    this.m.show();
    await this.sync();
  }
  close() { this.dialog?.show(false); this.pricing = null; this.win?.show(false); this.m.close(); }
  reset() { this.dialog?.show(false); this.win?.show(false); this.win = this.dialog = null; this.buy = this.sell = null; }

  async sync() {
    if (!this.win?.isOpen) return;
    const shown = await this.nested(this.m.tab), other = this.m.tab === 'buy' ? this.sell : this.buy;
    other?.el.classList.add('uia-hidden');
    shown?.el.classList.remove('uia-hidden');
    this.render();
  }

  private iconUrl(rid: number): string | undefined {
    const u = this.icons.get(rid);
    if (u === undefined) { this.icons.set(rid, ''); void this.d.icon(rid).then((x) => { this.icons.set(rid, x ?? ''); this.render(); }); }
    return u || undefined;
  }

  /** A listing's name: an item, a bag ability code (goid 46) or an archive code (46 with a Codes category). */
  name(l: K.Listing): string {
    const code = this.m.node?.tag !== undefined && (this.m.node.tag & 0x80000000) !== 0;
    if (l.goid === 46 && code) return `${this.d.named(l.descriptor >>> 7).name} code`;
    if (l.goid === 46) return `ability code ${(l.descriptor >>> 10) & 0x3fff}`;
    const n = K.descriptorCount(l.descriptor);
    return `${this.d.named(l.goid).name}${n > 1 ? ' ×' + n : ''}`;
  }

  private listingRow(l: K.Listing, mine: boolean): HTMLElement {
    const hud = this.host.hud;
    const n = this.d.named(l.goid === 46 ? 0 : l.goid);
    const busy = this.m.buying.has(l.id);
    const r = row(hud, this.name(l), { icon: l.goid === 46 ? undefined : n.icon, title: n.description, right: `${mine ? `fee ${(l.fee ?? K.listingFee(l.price)).toLocaleString('en-US')}  ` : ''}${l.price.toLocaleString('en-US')}` });
    r.dataset.listingId = String(l.id);
    const b = document.createElement('span');
    b.className = 'mxo-market-act';
    Object.assign(b.style, { marginLeft: '8px', padding: '0 6px', border: '1px solid rgba(64,255,64,.5)', cursor: busy ? 'default' : 'pointer', opacity: busy ? '.5' : '1', pointerEvents: 'auto' });
    writeText(hud, b, mine || this.m.mine.some((x) => x.id === l.id) ? 'De-list' : 'Buy');
    b.addEventListener('click', (e) => { e.stopPropagation(); if (!busy) this.m.buy(l); });
    r.append(b);
    return r;
  }

  render() {
    if (!this.win?.isOpen) return;
    const hud = this.host.hud, m = this.m;
    this.win.view.text('MP_Text_Items_Inv_InfoAvailible', `${this.d.info().toLocaleString('en-US')} info`);
    // Possessions: the bag; a click prices the item.
    const poss = listOf(this.win.view, 'CS_List_Items_Code', 'CS_Slider_Items_Code');
    poss.replaceChildren(...this.d.bag().map((it) => {
      const n = this.d.named(it.goid);
      const r = row(hud, `${n.name}${it.count > 1 ? ' ×' + it.count : ''}`, { icon: n.icon, title: n.description, selected: this.pricing?.slot === it.slot, onclick: () => void this.price(it) });
      r.dataset.slot = String(it.slot);
      return r;
    }));
    const v = m.tab === 'buy' ? this.buy : this.sell;
    if (v) {
      v.checked('MP_Option_Buy', m.tab === 'buy');
      v.checked('MP_Option_Sell', m.tab === 'sell');
      v.checked('MP_Option_Sort_Up', !m.sort.desc);
      v.checked('MP_Option_Sort_Down', m.sort.desc);
      for (const [n, key] of [['MP_Option_Name', 'name'], ['MP_Option_Level', 'level'], ['MP_Option_Stability', 'stability'], ['MP_Option_Organization', 'org'], ['MP_Option_Price', 'price'], ['MP_Option_Time', 'time']] as const) v.checked(n, m.sort.key === key);
      const named = (l: K.Listing) => this.name(l), level = (l: K.Listing) => (l.descriptor >>> 24) & 0xff;
      if (m.tab === 'buy') {
        const list = listOf(v, 'MP_List_Buying', 'MP_Slider_Buying');
        const cats = m.categories;
        const head = document.createElement('div'); head.className = 's8-head';
        writeText(hud, head, m.path.length ? m.path.map((c) => c.name).join(' > ') : 'Marketplace', colorOf(hud, 'Status_Headers', '#9cf'));
        if (cats) list.replaceChildren(head, ...cats.map((c: MarketCategory) => { const r = row(hud, c.name, { icon: this.iconUrl(c.icon), onclick: () => m.enter(c) }); r.dataset.category = c.name; return r; }));
        else {
          const rows = m.sorted(m.listings, named, level).map((l) => this.listingRow(l, false));
          if (!rows.length) { const e = document.createElement('div'); e.className = 's8-head'; writeText(hud, e, m.loading ? 'Searching…' : 'Nothing for sale here.', colorOf(hud, 'Text_Disabled', '#888')); rows.push(e); }
          list.replaceChildren(head, ...rows);
        }
        v.disabled('MP_Button_Back', !m.path.length);
        v.disabled('MP_Button_More', !m.more || !!cats);
      } else {
        const list = listOf(v, 'MP_List_Selling', 'MP_Slider_Selling');
        const rows = m.sorted(m.mine, named, level).map((l) => this.listingRow(l, true));
        if (!rows.length) { const e = document.createElement('div'); e.className = 's8-head'; writeText(hud, e, m.loading ? 'Asking the marketplace…' : 'You have nothing listed.', colorOf(hud, 'Text_Disabled', '#888')); rows.push(e); }
        list.replaceChildren(...rows);
        v.disabled('MP_Button_Back', true);
      }
    }
    const dlg = this.dialog;
    if (dlg?.isOpen && this.pricing) {
      const p = Number((dlg.view.node('EditText_SellingPrice')?.input as HTMLInputElement | undefined)?.value.replace(/[^\d]/g, '') || 0);
      dlg.view.text('Text_ListingFee', p > 0 ? K.listingFee(p).toLocaleString('en-US') : ' ');
      dlg.view.disabled('Button_Accept', !(p > 0) || m.placing || K.listingFee(p) > this.d.info());
    }
  }

  /** The Sell dialog for a bag item: its category from the GOB, a price, the fee. */
  async price(it: InventoryEntry) {
    const category = await this.d.category(it.goid);
    if (!category || !leafOf(category)) { this.host.hud.state.sys(`${this.d.named(it.goid).name} cannot be sold on the marketplace.`); this.host.hud.state.changed(); return; }
    this.pricing = { slot: it.slot, goid: it.goid, category };
    if (!this.dialog) {
      const l = await this.d.layout('dialog');
      if (!l) return;
      const w = (this.dialog = new Win(this.host, 'market-sell', l, [MARKET_LAYOUTS.dialog.root]));
      const input = w.view.node('EditText_SellingPrice')!.input as HTMLInputElement;
      input.inputMode = 'numeric';
      input.addEventListener('input', () => this.render());
      w.view.onClick('Button_Cancel', () => { this.pricing = null; w.show(false); this.render(); });
      w.view.onClick('Button_Accept', () => {
        const p = this.pricing, price = Number(input.value.replace(/[^\d]/g, '') || 0);
        if (p && this.m.place(p.slot, p.category, price)) { this.pricing = null; w.show(false); input.value = ''; }
        this.render();
      });
    }
    this.dialog.view.text('Label_Selling', `Selling: ${this.d.named(it.goid).name}`);
    (this.dialog.view.node('EditText_SellingPrice')!.input as HTMLInputElement).value = '';
    this.dialog.show(true);
    this.render();
    (this.dialog.view.node('EditText_SellingPrice')!.input as HTMLInputElement).focus();
  }
}
