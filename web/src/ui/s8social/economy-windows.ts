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
import { tradeOtherAccept } from '../uia/list-colors';
import { COMPILE_RESULTS, NOT_ENOUGH_INFO, compilePendingExpired, compileSeconds, fillName, storedCompileRecord, type ArchiveCode } from '../../net/compile';
import { currentItems } from '../items';
import { itemMouseText } from '../items/item-mousetext';
import { setMouseText } from '../uia/mouse-text';
import { buildDetailsOnlyMenu, ITEM_MENU_FALLBACK, ITEM_MENU_STR, setVendorMenuBridge } from '../items/item-menu';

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
  private ensuring: Promise<Win | null> | null = null;
  sel: { kind: 'stock' | 'bag'; id: number } | null = null;
  constructor(private c: EconCtx) {
    setVendorMenuBridge({
      get isOpen() { return !!this.self.win?.isOpen; },
      appraise: (slot) => this.sell(slot, true),
      sell: (slot) => this.sell(slot, false),
      self: this,
    } as { isOpen: boolean; appraise(s: number): void; sell(s: number): void; self: VendorWindow });
  }

  get isOpen() { return !!this.win?.isOpen; }
  ensure(): Promise<Win | null> {
    if (this.win) return Promise.resolve(this.win);
    if (this.ensuring) return this.ensuring;
    this.ensuring = (async () => {
      const l = await this.c.host.layout('vendor');
      if (!l) return null;
      if (this.win) return this.win;
      const w = (this.win = new Win(this.c.host, 'vendor', l));
      w.view.onClick('Vendor_Close', () => this.close());
      w.view.onClick('Vendor_Buy', () => { if (this.sel?.kind === 'stock') this.buy(this.sel.id); });
      w.view.onClick('Vendor_Sell', () => { if (this.sel?.kind === 'bag') this.sell(this.sel.id); });
      w.view.onClick('Vendor_Appraise', () => { if (this.sel?.kind === 'bag') this.sell(this.sel.id, true); });
      w.view.onClick('Vendor_BuyBack', () => this.buyback());
      w.view.onClick('CUIButton-0', () => this.c.hud.toggle('abilities'));
      w.view.show('Vendor_Toggle_Unusable', false); // the server sends no usability data
      return w;
    })().finally(() => { this.ensuring = null; });
    return this.ensuring;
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
    const tipDeps = { str: (id: number) => hud.data.str(id), abilityName: (id: number) => currentItems?.cx.core.named('ability', id).name ?? `ability ${id}` };
    const rows: HTMLElement[] = [];
    const head = (t: string) => { const e = document.createElement('div'); e.className = 's8-head'; writeText(hud, e, t, colorOf(hud, 'Status_Headers', '#9cf')); return e; };
    rows.push(head(v ? `Merchant (${v.items.length})` : 'Merchant: talk to a vendor'));
    for (const goid of v?.items ?? []) {
      const n = this.c.named(goid);
      const price = n.price ?? 100;
      const can = hud.state.info >= price;
      const rEl = row(hud, n.name, {
        icon: n.icon, right: fmtInfo(price), selected: this.sel?.kind === 'stock' && this.sel.id === goid, title: n.description,
        color: can ? undefined : colorOf(hud, 'Text_Disabled', '#888'),
        onclick: () => { this.sel = { kind: 'stock', id: goid }; this.render(); }, ondblclick: () => this.buy(goid),
      });
      rEl.dataset.vendorStockGoid = String(goid);
      // MouseText.uia: the stock item record (viewvendor.cpp 0x6210c035 -> FormatTooltip 0x621eea70)
      setMouseText(rEl, itemMouseText({ name: n.name, icon: n.icon, fields: currentItems?.cx.itemFieldsNow(goid), count: 1, deps: tipDeps }));
      rEl.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.sel = { kind: 'stock', id: goid };
        this.render();
        const items = currentItems;
        const entries = buildDetailsOnlyMenu().map((spec) => ({
          action: spec.action,
          fourcc: spec.fourcc,
          text: hud.data.str(spec.stringId) ?? spec.fallback,
          onClick: () => { void items?.infoPanel?.openItem(goid); },
        }));
        if (!items?.openItemMenu?.(entries, { x: e.clientX, y: e.clientY })) {
          void items?.infoPanel?.openItem(goid);
        }
      });
      rows.push(rEl);
    }
    rows.push(head('Your items'));
    for (const it of bag(hud)) {
      const n = this.c.named(it.goid);
      const quote = model.quotes.get(it.goid);
      const bEl = row(hud, `${itemName(this.c, it)}${it.count > 1 ? ' ×' + it.count : ''}`, {
        icon: n.icon, right: quote !== undefined ? `${fmtInfo(quote)} (appraised)` : `slot ${it.slot}`,
        selected: this.sel?.kind === 'bag' && this.sel.id === it.slot,
        onclick: () => { this.sel = { kind: 'bag', id: it.slot }; this.render(); }, ondblclick: () => this.sell(it.slot),
      });
      bEl.dataset.vendorBagSlot = String(it.slot);
      setMouseText(bEl, itemMouseText({ name: n.name, icon: n.icon, fields: currentItems?.cx.itemFieldsNow(it.goid), count: it.count, purityByte: it.purity, deps: tipDeps }));
      bEl.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.sel = { kind: 'bag', id: it.slot };
        this.render();
        const items = currentItems;
        const entries = [
          {
            action: 'details',
            fourcc: 'InfO',
            text: hud.data.str(ITEM_MENU_STR.details) ?? ITEM_MENU_FALLBACK.details,
            onClick: () => {
              if (it.ability) void items?.infoPanel?.openAbility(it.ability.id, { level: it.ability.level });
              else void items?.infoPanel?.openItem(it.goid, { slot: it.slot, count: it.count });
            },
          },
          {
            action: 'appraise',
            fourcc: 'MApr',
            text: hud.data.str(ITEM_MENU_STR.appraise) ?? ITEM_MENU_FALLBACK.appraise,
            onClick: () => this.sell(it.slot, true),
          },
          {
            action: 'sell',
            fourcc: 'MSel',
            text: hud.data.str(ITEM_MENU_STR.sell) ?? ITEM_MENU_FALLBACK.sell,
            onClick: () => this.sell(it.slot, false),
          },
        ];
        if (!items?.openItemMenu?.(entries, { x: e.clientX, y: e.clientY })) {
          void items?.infoPanel?.openItem(it.goid, { slot: it.slot, count: it.count });
        }
      });
      rows.push(bEl);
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
/**
 * Compile.uia as client.dll's Compile view (view 0x2b) runs it (../../net/compile.ts): the Compiler session (80 b9 with
 * the Code Compiler Tool; the server's 80 bc 969/968 opens the window), the code archive's codes in Crafting_Code_Tree,
 * and Compile (Crafting_Button_Action) sends 60 for the selected code, runs WriteCode_Progress and keeps the window
 * disabled until the server's 61, whose ResultCode picks WC_Result_Announce and WC_Result_Text.
 */
export class CompileWindow {
  win: Win | null = null;
  /** The selected archive slot. */
  sel: number | null = null;
  /** The compile waiting for its 61: what was sent, when, and the timer's estimate. */
  pending: { goid: number; slot: number; at: number; seconds: number; doneMark: number } | null = null;
  /** The result on show: from a 61, or the window's own not-enough-information refusal (sent nothing). */
  shown: { result: number; goid: number; at: number; local: boolean } | null = null;
  private timer = 0;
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

  /** The archive's codes, by name. */
  codes(): ArchiveCode[] {
    const m = this.c.hud.state.margin;
    this.c.model.syncArchive(m, m?.known ?? []);
    return [...this.c.model.archive.values()].sort((a, b) => this.c.named(a.goid).name.localeCompare(this.c.named(b.goid).name) || a.slot - b.slot);
  }
  /**
   * Compile the code in archive `slot` (the Compile button, 0x620836b0): below its cost the window answers 4 itself;
   * else 60, and the window waits for the 61. Returns what happened, or false when nothing could be done.
   */
  compile(slot: number): 'sent' | 'refused' | false {
    const code = this.c.model.archive.get(slot), tool = this.c.model.compile.toolSlot ?? this.toolSlot();
    if (!code || tool === null || this.pending) return false;
    const n = this.c.named(code.goid);
    const now = performance.now();
    if (this.c.hud.state.info < E.compileCost(n.price)) {
      this.shown = { result: NOT_ENOUGH_INFO, goid: code.goid, at: now, local: true };
      this.render();
      return 'refused';
    }
    this.c.rpc(storedCompileRecord(code.goid, slot, tool));
    this.pending = { goid: code.goid, slot, at: now, seconds: compileSeconds(n.complexity ?? 0), doneMark: this.c.model.compileDone.length };
    this.shown = null;
    if (!this.timer) this.timer = window.setInterval(() => this.render(), 250);
    this.render();
    return 'sent';
  }
  async ensure() {
    if (this.win) return this.win;
    const l = await this.c.host.layout('compile');
    if (!l) return null;
    const w = (this.win = new Win(this.c.host, 'compile', l));
    w.view.onClick('Crafting_Button_Close', () => { if (this.pending) return; this.deactivate(); w.show(false); });
    w.view.onClick('Crafting_Button_Action', () => { if (this.sel !== null) this.compile(this.sel); });
    w.view.show('Crafting_Button_Resize', false);
    for (const n of ['WC_SignalBoost_1', 'WC_SignalBoost_2', 'WC_SignalBoost_3']) w.view.show(n, false);
    return w;
  }
  async sync() {
    const open = this.c.model.compile.open;
    if (open && !this.isOpen) { const w = await this.ensure(); w?.show(true); }
    if (!open && this.isOpen && !this.pending) this.win!.show(false);
    this.render();
  }

  /** Drop the in-flight compile (a disconnect). No system line and no record. */
  releasePending() {
    this.pending = null;
    if (this.timer) { clearInterval(this.timer); this.timer = 0; }
    this.render();
  }

  /** Takes the 61 that answers the pending compile (the view's 0x62083820). */
  private settle() {
    const p = this.pending;
    if (!p) return;
    const done = this.c.model.compileDone[p.doneMark];
    if (done) {
      this.pending = null;
      if (this.timer) { clearInterval(this.timer); this.timer = 0; }
      // 2 resets the window and shows nothing (0x62082cff -> 0x620806f0).
      this.shown = COMPILE_RESULTS[done.result] ? { result: done.result, goid: p.goid, at: done.at, local: false } : null;
      return;
    }
    if (!compilePendingExpired(p.at, p.seconds, performance.now())) return;
    this.pending = null;
    if (this.timer) { clearInterval(this.timer); this.timer = 0; }
    this.c.hud.state.sys('The compile did not finish.');
    this.c.hud.state.changed();
  }

  render() {
    this.settle();
    const w = this.win;
    if (!w?.isOpen) return;
    const { hud } = this.c;
    const busy = !!this.pending;
    const codes = this.codes();
    if (this.sel !== null && !this.c.model.archive.has(this.sel)) this.sel = null;
    const list = listIn(w, 'Crafting_Code_Tree', 'Crafting_Slider');
    list.replaceChildren(...codes.map((code) => {
      const n = this.c.named(code.goid);
      return row(hud, n.name, { icon: n.icon, right: `×${code.charges} · ${fmtInfo(E.compileCost(n.price))}`, selected: this.sel === code.slot,
        onclick: () => { if (!busy) { this.sel = code.slot; this.render(); } }, ondblclick: () => { if (!busy) this.compile(code.slot); } });
    }));
    const code = this.sel !== null ? this.c.model.archive.get(this.sel) ?? null : null;
    const n = code ? this.c.named(code.goid) : null;
    w.view.icon('WC_SelectedItem_Icon', n?.icon);
    if (code && n) {
      w.view.text('WC_SelectedItem_Desc', `{c:00FFFF}${n.name}{/c}\nComplexity ${n.complexity ?? '?'}   Cost ${fmtInfo(E.compileCost(n.price))} info\nCharges ${code.charges}${n.description ? '\n\n' + n.description : ''}`);
    } else w.view.text('WC_SelectedItem_Desc', codes.length ? 'Select a code.' : 'Your code archive has no codes to compile.');
    w.view.textParams('TextWealthCost', fmtInfo(hud.state.info));
    // While compiling the window takes no input (0x620837ff disables Crafting_BG until the 61).
    w.view.disabled('Crafting_Button_Action', busy || !code);
    w.view.disabled('Crafting_Button_Close', busy);
    const p = this.pending;
    w.view.progress('WriteCode_Progress', p ? Math.min(1, (performance.now() - p.at) / 1000 / p.seconds) : 0);
    const r = this.shown, t = r ? COMPILE_RESULTS[r.result] : null;
    w.view.show('WC_ResultWindow', !!t);
    if (r && t) {
      const name = this.c.named(r.goid).name;
      // The client's own strings; the label keeps its layout colour (no colour set, 0x62082bb0).
      w.view.text('WC_Result_Announce', hud.data.str(t.announce) ?? (r.result === 0 ? 'SUCCESS' : 'FAILED'));
      w.view.text('WC_Result_Text', fillName(hud.data.str(t.text) ?? '%s', name));
    }
  }
}
