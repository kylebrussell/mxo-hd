/**
 * Vendor.uia, Trading.uia and Compile.uia, bound to the lane C model and the HUD's inventory and information.
 *  - Vendor: the server's stock (81 0d) and your bag in one tree; Buy (81 0e), Sell / Appraise (81 11), Buy Back
 *    (81 0e … 01) with the last sale in Vendor_Buyback_List; prices from the GOB's InvItem/VendorPrice (the server's
 *    vendor_prices.csv matches it row for row), the server's own price on every reply.
 *  - Trading: both sides' offers (81 83/84/86/87), add or remove bag items and information (81 85), accept, clear, cancel.
 *  - Compile: the recipes you know (margin 0a + learned), ingredients from the install's Cookbook.cbb against your bag,
 *    cost 12 % of the vendor price, Compile (81 2e) inside the session the Code Compiler Tool opens (80 b9 969).
 */
import * as E from '../../net/economy';
import type { InventoryEntry } from '../../net/margin';
import type { Hud } from '../index';
import type { Named } from '../data';
import type { Recipe } from '../../formats/cookbook';
import type { SocialModel } from './model';
import { Win, colorOf, fmtInfo, listIn, row, writeText, type WinHost } from './win';
import { promptText } from './dialogs';
import { compileAnnounce, tradeOtherAccept } from '../uia/list-colors';

export interface EconCtx {
  host: WinHost;
  hud: Hud;
  model: SocialModel;
  rpc(b: Uint8Array): void;
  named(goid: number): Named;
  cookbook(): Promise<Map<number, Recipe> | null>;
}

const isBag = (slot: number) => slot >= 1 && slot <= 96;
const bag = (hud: Hud): InventoryEntry[] => [...hud.state.inventory.values()].filter((i) => isBag(i.slot)).sort((a, b) => a.slot - b.slot);
const itemName = (c: EconCtx, i: { goid: number; descriptor?: number }) => (i.goid === 46 && i.descriptor ? `ability code ${(i.descriptor >>> 10) & 0x3fff}` : c.named(i.goid).name);

// ================================================================ vendor
export class VendorWindow {
  win: Win | null = null;
  sel: { kind: 'stock' | 'bag'; id: number } | null = null;
  constructor(private c: EconCtx) {}

  get isOpen() { return !!this.win?.isOpen; }
  async ensure(): Promise<Win | null> {
    if (this.win) return this.win;
    const l = await this.c.host.layout('vendor');
    if (!l) return null;
    const w = (this.win = new Win(this.c.host, 'vendor', l));
    w.view.onClick('Vendor_Close', () => this.close());
    w.view.onClick('Vendor_Buy', () => { if (this.sel?.kind === 'stock') this.buy(this.sel.id); });
    w.view.onClick('Vendor_Sell', () => { if (this.sel?.kind === 'bag') this.sell(this.sel.id); });
    w.view.onClick('Vendor_Appraise', () => { if (this.sel?.kind === 'bag') this.sell(this.sel.id, true); });
    w.view.onClick('Vendor_BuyBack', () => this.buyback());
    w.view.onClick('CUIButton-0', () => this.c.hud.toggle('abilities'));
    w.view.show('Vendor_Toggle_Unusable', false); // the server sends no usability data
    return w;
  }
  async open() { const w = await this.ensure(); if (!w) { this.c.hud.state.sys('The Vendor layout is not available in this install.'); return; } w.show(true); this.render(); }
  close() { if (this.c.model.vendor) this.c.rpc(E.vendorCloseRecord()); this.c.model.vendor = null; this.win?.show(false); }
  buy(goid: number) { this.c.rpc(E.vendorBuyRecord(goid)); }
  sell(slot: number, appraise = false) { this.c.rpc(E.vendorSellRecord(slot, appraise)); }
  buyback() { this.c.rpc(E.vendorBuybackRecord()); }

  render() {
    const w = this.win;
    if (!w?.isOpen) return;
    const { hud, model } = this.c;
    const v = model.vendor;
    w.view.text('Vendor_Label_Name', `${hud.data.str(w.view.node('Vendor_Label_Name')!.w.textId) ?? 'Merchant Inventory'}   ${fmtInfo(hud.state.info)} info`);
    const list = listIn(w, 'Vendor_List', 'Vendor_Slider');
    const rows: HTMLElement[] = [];
    const head = (t: string) => { const e = document.createElement('div'); e.className = 's8-head'; writeText(hud, e, t, colorOf(hud, 'Status_Headers', '#9cf')); return e; };
    rows.push(head(v ? `Merchant (${v.items.length})` : 'Merchant: talk to a vendor'));
    for (const goid of v?.items ?? []) {
      const n = this.c.named(goid);
      const price = n.price ?? 100;
      const can = hud.state.info >= price;
      rows.push(row(hud, n.name, {
        icon: n.icon, right: fmtInfo(price), selected: this.sel?.kind === 'stock' && this.sel.id === goid, title: n.description,
        color: can ? undefined : colorOf(hud, 'Text_Disabled', '#888'),
        onclick: () => { this.sel = { kind: 'stock', id: goid }; this.render(); }, ondblclick: () => this.buy(goid),
      }));
    }
    rows.push(head('Your items'));
    for (const it of bag(hud)) {
      const n = this.c.named(it.goid);
      const quote = model.quotes.get(it.goid);
      rows.push(row(hud, `${itemName(this.c, it)}${it.count > 1 ? ' ×' + it.count : ''}`, {
        icon: n.icon, right: quote !== undefined ? `${fmtInfo(quote)} (appraised)` : `slot ${it.slot}`,
        selected: this.sel?.kind === 'bag' && this.sel.id === it.slot,
        onclick: () => { this.sel = { kind: 'bag', id: it.slot }; this.render(); }, ondblclick: () => this.sell(it.slot),
      }));
    }
    list.replaceChildren(...rows);
    w.view.disabled('Vendor_Buy', !(v && this.sel?.kind === 'stock'));
    w.view.disabled('Vendor_Sell', !(v && this.sel?.kind === 'bag'));
    w.view.disabled('Vendor_Appraise', !(v && this.sel?.kind === 'bag'));
    w.view.disabled('Vendor_BuyBack', !model.lastSale);
    const bb = listIn(w, 'Vendor_Buyback_List');
    const s = model.lastSale;
    bb.replaceChildren(s ? row(hud, `Last sold: ${itemName(this.c, s)}${E.descriptorCount(s.descriptor) > 1 && s.goid !== 46 ? ' ×' + E.descriptorCount(s.descriptor) : ''}`, { right: fmtInfo(s.price), icon: this.c.named(s.goid).icon }) : row(hud, 'Nothing to buy back.', { color: colorOf(hud, 'Text_Disabled', '#888') }));
  }
}

// ================================================================ secure trade
export class TradeWindow {
  win: Win | null = null;
  constructor(private c: EconCtx) {}
  get isOpen() { return !!this.win?.isOpen; }
  async ensure() {
    if (this.win) return this.win;
    const l = await this.c.host.layout('trading');
    if (!l) return null;
    const w = (this.win = new Win(this.c.host, 'trade', l));
    w.view.onClick('Trading_Button_Cancel', () => this.cancel());
    w.view.onClick('Trading_Button_Close', () => this.cancel());
    w.view.onClick('Trading_Button_Clear', () => this.c.rpc(E.tradeActionRecord(E.TRADE_ACTION.clear)));
    w.view.onClick('Trading_Check_Self_Accept', () => this.accept(!this.c.model.trade?.mine.accepted));
    w.view.onClick('Trading_Info_Self', () => void this.askInfo());
    return w;
  }
  /** Starts a trade with a player (view and spawn as targeted): 81 82 with no item; the window opens on 81 83. */
  request(view: number, spawn: number, info = 0, slot = E.NO_SLOT) { this.c.rpc(E.tradeRequestRecord(E.handleOf(view, spawn), info, slot)); }
  addItem(slot: number, quantity = 0) { this.c.rpc(E.tradeActionRecord(E.TRADE_ACTION.add, { slot, quantity })); }
  removeItem(slot: number) { this.c.rpc(E.tradeActionRecord(E.TRADE_ACTION.remove, { slot })); }
  /** Sets your offered information to `amount` (81 85 adds or removes the difference). */
  setInfo(amount: number) {
    const cur = this.c.model.trade?.mine.info ?? 0;
    if (amount > cur) this.c.rpc(E.tradeActionRecord(E.TRADE_ACTION.add, { info: amount - cur }));
    else if (amount < cur) this.c.rpc(E.tradeActionRecord(E.TRADE_ACTION.remove, { info: cur - amount }));
  }
  accept(on = true) { this.c.rpc(E.tradeActionRecord(on ? E.TRADE_ACTION.accept : E.TRADE_ACTION.resetAccept)); }
  cancel() { if (this.c.model.trade) this.c.rpc(E.tradeActionRecord(E.TRADE_ACTION.cancel)); else this.win?.show(false); }
  private async askInfo() {
    const v = await promptText(this.c.host, 'Information to offer', String(this.c.model.trade?.mine.info ?? 0), true);
    if (v !== null && v !== '') this.setInfo(Math.min(Number(v), this.c.hud.state.info));
  }

  async sync() {
    const t = this.c.model.trade;
    if (t && !this.isOpen) { const w = await this.ensure(); w?.show(true); }
    if (!t && this.isOpen) this.win!.show(false);
    this.render();
  }
  render() {
    const w = this.win, t = this.c.model.trade;
    if (!w?.isOpen || !t) return;
    const { hud } = this.c;
    w.view.textParams('Trading_Label_Trading_Partner', t.partner);
    w.view.textParams('Trading_Info_Other', fmtInfo(t.theirs.info));
    w.view.textParams('Trading_Info_Self', fmtInfo(t.mine.info));
    // Stock: Accepted in Text_Normal, Considering in Text_Disabled (client.dll 0x621079c0, ../uia/list-colors.ts).
    const acc = tradeOtherAccept(t.theirs.accepted);
    w.view.text('Trading_Label_Other_Accept', hud.data.str(acc.stringId) ?? acc.text, colorOf(hud, acc.color, t.theirs.accepted ? '#fff' : '#909090'));
    w.view.checked('Trading_Check_Self_Accept', t.mine.accepted);
    const other = listIn(w, 'Trading_List_Other', 'Trading_Slider_Other');
    other.replaceChildren(...t.theirs.items.map((i) => row(hud, `${itemName(this.c, i)}${i.quantity > 1 ? ' ×' + i.quantity : ''}`, { icon: this.c.named(i.goid).icon })));
    const self = listIn(w, 'Trading_List_Self', 'Trading_Slider_Self');
    const offered = new Set(t.mine.items.map((i) => i.slot));
    const rows: HTMLElement[] = [];
    for (const i of t.mine.items) {
      const it = hud.state.inventory.get(i.slot);
      rows.push(row(hud, `${it ? itemName(this.c, it) : 'slot ' + i.slot}${i.quantity > 1 ? ' ×' + i.quantity : ''}`, { icon: it ? this.c.named(it.goid).icon : undefined, right: 'remove', onclick: () => this.removeItem(i.slot) }));
    }
    const head = document.createElement('div'); head.className = 's8-head'; writeText(hud, head, 'Your bag (click to offer)', colorOf(hud, 'Status_Headers', '#9cf'));
    rows.push(head);
    for (const it of bag(hud)) if (!offered.has(it.slot)) rows.push(row(hud, `${itemName(this.c, it)}${it.count > 1 ? ' ×' + it.count : ''}`, { icon: this.c.named(it.goid).icon, color: colorOf(hud, 'Text_Disabled', '#aaa'), onclick: () => this.addItem(it.slot) }));
    self.replaceChildren(...rows);
  }
}

// ================================================================ compile
export class CompileWindow {
  win: Win | null = null;
  sel: number | null = null;
  filter: 'ready' | 'all' = 'ready';
  private book: Map<number, Recipe> | null = null;
  constructor(private c: EconCtx) {}
  get isOpen() { return !!this.win?.isOpen; }

  /** The bag slot of a Code Compiler Tool, if you have one. */
  toolSlot(): number | null { for (const it of bag(this.c.hud)) if (it.goid === E.COMPILE.tool) return it.slot; return null; }
  /** Opens the session (the server's 80 bc 969/968 opens the window). */
  activate(): boolean {
    const slot = this.toolSlot();
    if (slot === null) { this.c.hud.state.sys('Compile Items needs a Code Compiler Tool in your bag.'); this.c.hud.state.changed(); return false; }
    this.c.model.compile.toolSlot = slot;
    this.c.rpc(E.toolActivateRecord(E.COMPILE.ability, slot, true));
    return true;
  }
  deactivate() { const s = this.c.model.compile.toolSlot ?? this.toolSlot(); if (s !== null) this.c.rpc(E.toolActivateRecord(E.COMPILE.ability, s, false)); }
  async compile(goid: number) {
    this.book ??= await this.c.cookbook();
    const r = this.book?.get(goid);
    const slot = this.c.model.compile.toolSlot ?? this.toolSlot();
    if (!r || slot === null) return false;
    this.c.rpc(E.compileRecord(goid, slot, r.ingredients));
    return true;
  }
  async ensure() {
    if (this.win) return this.win;
    const l = await this.c.host.layout('compile');
    if (!l) return null;
    this.book = await this.c.cookbook();
    const w = (this.win = new Win(this.c.host, 'compile', l));
    w.view.onClick('Crafting_Button_Close', () => { this.deactivate(); w.show(false); });
    w.view.onClick('Crafting_Button_Action', () => { if (this.sel !== null) this.compile(this.sel); });
    w.view.show('Crafting_Button_Resize', false);
    for (const n of ['WC_SignalBoost_1', 'WC_SignalBoost_2', 'WC_SignalBoost_3']) w.view.show(n, false);
    return w;
  }
  async sync() {
    const open = this.c.model.compile.open;
    if (open && !this.isOpen) { const w = await this.ensure(); w?.show(true); }
    if (!open && this.isOpen) this.win!.show(false);
    this.render();
  }

  /** Known recipes: the margin's list plus what you learned by decompiling. */
  known(): number[] { return [...new Set([...(this.c.hud.state.margin?.recipes ?? []), ...this.c.model.learned.map((l) => l.goid)])]; }
  /** What a recipe needs against your bag: per ingredient goid, need and have. */
  needs(goid: number): { goid: number; need: number; have: number }[] {
    const r = this.book?.get(goid);
    if (!r) return [];
    const need = new Map<number, number>();
    for (const g of r.ingredients) need.set(g, (need.get(g) ?? 0) + 1);
    const have = new Map<number, number>();
    for (const it of bag(this.c.hud)) have.set(it.goid, (have.get(it.goid) ?? 0) + it.count);
    return [...need].map(([g, n]) => ({ goid: g, need: n, have: have.get(g) ?? 0 }));
  }
  ready(goid: number) { const n = this.needs(goid); return n.length > 0 && n.every((x) => x.have >= x.need); }

  render() {
    const w = this.win;
    if (!w?.isOpen) return;
    const { hud, model } = this.c;
    const known = this.known().filter((g) => this.book?.has(g));
    const ready = known.filter((g) => this.ready(g));
    w.view.text('WC_WriteCodeText', `${ready.length} of ${known.length} known recipes ready — click to show ${this.filter === 'ready' ? 'all' : 'ready only'}`);
    const wt = w.view.node('WC_WriteCodeText');
    if (wt && !wt.el.dataset.bound) { wt.el.dataset.bound = '1'; wt.el.classList.add('uia-hit'); wt.el.style.pointerEvents = 'auto'; wt.el.addEventListener('click', () => { this.filter = this.filter === 'ready' ? 'all' : 'ready'; this.render(); }); }
    const list = listIn(w, 'Crafting_Code_Tree', 'Crafting_Slider');
    const shown = (this.filter === 'ready' && ready.length ? ready : known).slice(0, 400);
    list.replaceChildren(...shown.map((g) => {
      const n = this.c.named(g);
      const cost = E.compileCost(n.price);
      return row(hud, n.name, { icon: n.icon, right: `C${n.complexity ?? '?'} · ${fmtInfo(cost)}`, selected: this.sel === g, color: this.ready(g) ? undefined : colorOf(hud, 'Text_Disabled', '#888'), onclick: () => { this.sel = g; this.render(); }, ondblclick: () => this.compile(g) });
    }));
    const sel = this.sel;
    const n = sel !== null ? this.c.named(sel) : null;
    w.view.icon('WC_SelectedItem_Icon', n?.icon);
    if (sel !== null && n) {
      const lines = this.needs(sel).map((x) => `${x.have >= x.need ? '{c:00FF00}' : '{c:FF6060}'}${this.c.named(x.goid).name} ${Math.min(x.have, x.need)}/${x.need}{/c}`);
      w.view.text('WC_SelectedItem_Desc', `{c:00FFFF}${n.name}{/c}\nDifficulty ${n.complexity ?? '?'}   Cost ${fmtInfo(E.compileCost(n.price))} info\n\n${lines.join('\n')}${n.description ? '\n\n' + n.description : ''}`);
    } else w.view.text('WC_SelectedItem_Desc', 'Select a recipe.');
    w.view.textParams('TextWealthCost', fmtInfo(hud.state.info));
    w.view.disabled('Crafting_Button_Action', sel === null || !this.ready(sel));
    const last = model.compileResults[model.compileResults.length - 1];
    w.view.show('WC_ResultWindow', !!last);
    if (last) {
      // Stock: SUCCESS or FAILED in the label's own layout colour (client.dll 0x62082bb0, ../uia/list-colors.ts).
      const ann = compileAnnounce(last.result === 1);
      w.view.text('WC_Result_Announce', hud.data.str(ann.stringId) ?? ann.text);
      const msg = [...hud.state.chat].reverse().find((e) => e.line.kind === 'system' && e.at >= last.at - 50 && e.at <= last.at + 2000);
      w.view.text('WC_Result_Text', `${this.c.named(last.item).name}${last.result === 1 ? ` into slot ${last.slot}` : ''}${msg ? '\n' + msg.line.text : ''}`);
    }
    w.view.progress('WriteCode_Progress', last ? 1 : 0);
  }
}
