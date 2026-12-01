/**
 * CS Assist in the stock layouts (./support-model.ts has the behaviour and its client.dll evidence): HELP_CS_Common.uia
 * is the frame (title, close, the Instructions / Knowledge Base / CS Tickets tabs) and each page is its own layout,
 * moved to the frame's Help_LayoutMarker as the client places its sub-views (0x620911fc: the marker's rect).
 */
import type { UiaLayout } from '../../formats/uia';
import { Win, colorOf, writeText, type WinHost } from '../s8social/win';
import { confirmBox } from '../s8social/dialogs';
import { layoutTextures, renderUia, type UiaView } from '../uia/render';
import { STR, modifiedText, type Page, type SupportModel } from './support-model';
import { DETAILS_MAX, SERVER_TEXT_MAX } from '../../net/support';

export const SUPPORT_LAYOUTS = {
  frame: { rid: 0x12000385, root: 'Help_Window-frame' },
  topics: { rid: 0x12000384, root: 'Help_LayoutMarker' },
  kb: { rid: 0x12000386, root: 'Help_LayoutMarker' },
  newTicket: { rid: 0x12000387, root: 'Help_LayoutMarker' },
  comments: { rid: 0x12000388, root: 'Help_LayoutMarker' },
  tickets: { rid: 0x12000389, root: 'Help_LayoutMarker' },
} as const;
export type SupportLayout = keyof typeof SUPPORT_LAYOUTS;
const TABS = { topics: 'Help_Option-Topics', kb: 'Help_Option-KB', tickets: 'Help_Option-CS_Tickets' } as const;
const MANUAL_TIP = 'Display Help opens SOE\'s online manual (lith.thematrixonline.net/manual) in the client\'s browser; that site is gone.';

let cssDone = false;
const CSS = `
.cs-text { white-space: pre-wrap; overflow-wrap: anywhere; padding: 2px 4px; user-select: text; }
.cs-select { position: absolute; inset: 0; width: 100%; height: 100%; background: rgba(0, 0, 0, .6); color: #cfe; border: 0; font: 11px ui-sans-serif, system-ui, sans-serif; pointer-events: auto; }
.cs-area { position: absolute; inset: 0; width: 100%; height: 100%; resize: none; background: transparent; border: 0; outline: 0; color: #fff; padding: 2px 4px; font: inherit; pointer-events: auto; }
.cs-row { display: flex; cursor: pointer; min-height: 16px; }
.cs-row.sel { background: rgba(64, 255, 64, .18); }
.cs-row > span { flex: none; overflow: hidden; white-space: nowrap; }
`;

export interface SupportWindowDeps {
  layout(k: SupportLayout): Promise<UiaLayout | null>;
}

export class SupportWindow {
  win: Win | null = null;
  readonly pages = new Map<Exclude<Page, never>, UiaView>();
  private areas: { details?: HTMLTextAreaElement; comment?: HTMLTextAreaElement } = {};
  private selects: { category?: HTMLSelectElement; subcategory?: HTMLSelectElement } = {};
  /** The bug box (for tests). */
  confirm: Win | null = null;
  constructor(private host: WinHost, readonly m: SupportModel, private d: SupportWindowDeps) {}
  get isOpen() { return !!this.win?.isOpen; }

  async open(bug: boolean) {
    if (!cssDone && typeof document !== 'undefined') { const s = document.createElement('style'); s.textContent = CSS; document.head.append(s); cssDone = true; }
    if (!this.win) {
      const l = await this.d.layout('frame');
      if (!l) { this.host.hud.state.sys('The CS Assist layouts are not available in this install.'); this.host.hud.state.changed(); return; }
      await this.host.ctx().art.preload(layoutTextures(l)).catch(() => undefined);
      if (!this.win) {
        const w = (this.win = new Win(this.host, 'support', l, [SUPPORT_LAYOUTS.frame.root]));
        w.view.onClick('HELP_Button-close', () => this.close());
        for (const [t, n] of Object.entries(TABS)) w.view.onClick(n, () => this.m.tab(t as keyof typeof TABS));
        w.onClose = () => { if (this.m.open) this.m.close(); };
      }
    }
    this.m.openAssist(bug);
    this.win.show(true);
    await this.sync();
  }
  close() { this.m.close(); this.win?.show(false); }
  /** Drop the views (the HUD's context changed); they are built again on the next open. */
  reset() { this.win?.show(false); this.win = null; this.pages.clear(); this.areas = {}; this.selects = {}; }

  private building = new Map<Page, Promise<UiaView | null>>();
  private view(p: Page): Promise<UiaView | null> {
    const have = this.pages.get(p);
    if (have) return Promise.resolve(have);
    let b = this.building.get(p);
    if (!b) {
      b = (async () => {
        const l = await this.d.layout(p);
        if (!l || !this.win) return null;
        const ctx = this.host.ctx();
        await ctx.art.preload(layoutTextures(l)).catch(() => undefined);
        if (!this.win) return null;
        const v = renderUia(l, ctx, 'cs-' + p, [SUPPORT_LAYOUTS[p].root]);
        // The client moves the page's root to the frame's marker (0x620911fc); the frame's view is the containing block.
        const frame = this.win.view.box, marker = this.win.view.node('Help_LayoutMarker')?.w ?? { x: 57, y: 57 };
        Object.assign(v.el.style, { position: 'absolute', left: marker.x - frame.x + 'px', top: marker.y - frame.y + 'px' });
        this.win.view.el.append(v.el);
        this.bind(p, v);
        this.pages.set(p, v);
        return v;
      })().finally(() => this.building.delete(p));
      this.building.set(p, b);
    }
    return b;
  }

  /** Shows the model's page (building it once) and draws everything. */
  async sync() {
    if (!this.m.open) { this.win?.show(false); return; }
    if (!this.win?.isOpen) return;
    const page = this.m.page;
    const v = await this.view(page);
    if (this.m.page !== page) return; // moved on meanwhile; the newer sync draws
    for (const [p, pv] of this.pages) pv.el.classList.toggle('uia-hidden', p !== page);
    if (page === 'newTicket' && v) { if (this.areas.details) this.areas.details.value = this.m.details; }
    if (page === 'comments' && v && this.areas.comment) this.areas.comment.value = this.m.comment;
    this.render();
  }

  private textIn(v: UiaView, name: string, slider: string | null, text: string) {
    const c = v.content(name, 'cs-text');
    if (!c) return;
    if (slider && !c.dataset.bound) { c.dataset.bound = '1'; v.bindScroll(slider, c); }
    if (c.dataset.src !== text) { c.dataset.src = text; c.textContent = text.replace(/\r\n/g, '\n'); }
  }
  private area(v: UiaView, name: string, max: number, onInput: (t: string) => void): HTMLTextAreaElement | undefined {
    const n = v.node(name);
    if (!n) return;
    n.input?.remove();
    const t = document.createElement('textarea');
    t.className = 'uia-input cs-area';
    t.maxLength = max;
    t.addEventListener('input', () => onInput(t.value));
    n.el.append(t);
    return t;
  }
  private select(v: UiaView, name: string, onChange: (i: number) => void): HTMLSelectElement | undefined {
    const n = v.node(name);
    if (!n) return;
    const s = document.createElement('select');
    s.className = 'cs-select';
    s.addEventListener('change', () => onChange(s.selectedIndex));
    n.el.append(s);
    return s;
  }

  private bind(p: Page, v: UiaView) {
    const m = this.m;
    if (p === 'topics') {
      v.disabled('CS_Topics_Manual', true);
      const b = v.node('CS_Topics_Manual');
      if (b) b.el.title = MANUAL_TIP;
    } else if (p === 'kb') {
      const input = v.node('HELP_CS_Search_Input')?.input;
      v.onClick('HELP_CS_Button-search_article', () => { if (!m.searching) m.search(input?.value ?? ''); });
      v.onClick('HELP_CS_Button-create_cs_ticket', () => m.createTicket());
    } else if (p === 'newTicket') {
      this.selects.category = this.select(v, 'HELP_CS_dropdown_category', (i) => m.selectCategory(i));
      this.selects.subcategory = this.select(v, 'HELP_CS_dropdown_subcategory', (i) => m.selectSubcategory(i));
      // The stock box takes 4000 characters (0x62094970); the server keeps 3500 UTF-8 bytes and refuses more.
      this.areas.details = this.area(v, 'HELP_CS_details', DETAILS_MAX, (t) => m.type(t));
      if (this.areas.details) this.areas.details.title = `At most ${SERVER_TEXT_MAX} bytes are kept by this server.`;
      v.onClick('HELP_CS_option_ticket', () => m.setBug(false));
      v.onClick('HELP_CS_option_bug', () => m.setBug(true));
      v.onClick('HELP_CS_label_ticket', () => m.setBug(false));
      v.onClick('HELP_CS_label_bug', () => m.setBug(true));
      // The Ticket box while tickets are not allowed (0x62094bec): Bug, and why.
      v.onClick('HELP_CS_option_ticket_fake', () => { if (!m.ticketAllowed) { m.setBug(true); void confirmBox(this.host, m.str(STR.csAssist), m.str(STR.tooMany), true); } });
      v.onClick('HELP_Button-submit', () => void this.submit());
      v.onClick('HELP_Button-cancel', () => m.cancelNewTicket());
    } else if (p === 'tickets') {
      v.onClick('HELP_Button-add_comment', () => m.addComment());
      v.onClick('HELP_Button-delete', () => m.deleteTicket());
      v.onClick('HELP_Button-refresh', () => m.refresh());
    } else if (p === 'comments') {
      this.areas.comment = this.area(v, 'CS_Comments_Edit', DETAILS_MAX, (t) => m.typeComment(t));
      v.onClick('HELP_Button-submit', () => m.submitComment(this.areas.comment?.value ?? ''));
      v.onClick('HELP_Button-cancel', () => m.cancelComment());
    }
  }

  /** Submit (CsNS): a bug asks first (0x620948a0). */
  async submit() {
    const m = this.m;
    if (!m.submitOn) return;
    if (m.submitNeedsConfirm) {
      const yes = await confirmBox(this.host, m.str(STR.csAssist), m.str(STR.bugConfirm), false, { onOpen: (w) => { this.confirm = w; } });
      this.confirm = null;
      if (!yes) return;
    }
    m.submit();
  }

  render() {
    const w = this.win, m = this.m;
    if (!w?.isOpen || !m.open) return;
    for (const [t, n] of Object.entries(TABS)) w.view.checked(n, m.lastTab === t);
    const v = this.pages.get(m.page);
    if (!v) return;
    if (m.page === 'topics') this.textIn(v, 'CS_Topics_Text', 'HELP_CS_slider2', m.topicsText);
    else if (m.page === 'kb') {
      this.textIn(v, 'HELP_CS_article_contents', 'CUISlider-4', m.kbText);
      v.disabled('HELP_CS_Button-search_article', m.searching);
      v.show('HELP_CS_Button-create_cs_ticket', m.createOn);
      const list = v.content('HELP_CS_search_results', 'uia-list s8-list')!;
      if (!list.dataset.bound) { list.dataset.bound = '1'; v.bindScroll('HELP_CS_slider2', list); }
      list.replaceChildren(...m.results.map((r) => this.row([[80, r.id], [0, r.title]], false, () => m.readArticle(r.id), { article: r.id })));
    } else if (m.page === 'newTicket') {
      const cat = this.selects.category, sub = this.selects.subcategory;
      if (cat) { fillSelect(cat, m.categories.map((c) => c.name), m.category); }
      if (sub) { fillSelect(sub, m.categories[m.category]?.subcategories.map((s) => s.name) ?? [], m.subcategory); }
      v.checked('HELP_CS_option_bug', m.bug);
      v.checked('HELP_CS_option_ticket', !m.bug);
      // Ticket while allowed; otherwise its box is the stand-in that explains (0x62093c40).
      v.show('HELP_CS_option_ticket', m.ticketAllowed);
      v.show('HELP_CS_option_ticket_fake', !m.ticketAllowed);
      v.disabled('HELP_CS_label_ticket', !m.ticketAllowed);
      v.disabled('HELP_Button-submit', !m.submitOn);
    } else if (m.page === 'tickets') {
      this.textIn(v, 'HELP_CS_contents', 'HELP_CS_slider2', m.ticketText);
      const list = v.content('HELP_CS_tickets', 'uia-list s8-list')!;
      if (!list.dataset.bound) { list.dataset.bound = '1'; v.bindScroll('HELP_CS_slider1', list); }
      // The columns under their header buttons (Ticket ID, Character, Category, Date Modified, Status: 124 px each).
      list.replaceChildren(...m.tickets.map((t) => this.row([[124, String(t.id)], [124, t.character], [124, m.categoryName(t.category)], [124, modifiedText(t.modified)], [0, m.statusName(t.status)]],
        m.selected === t.id, () => { if (!m.waiting) m.selectTicket(t.id); }, { ticket: String(t.id) })));
      const none = m.selected == null || m.waiting;
      v.disabled('HELP_Button-add_comment', none);
      v.disabled('HELP_Button-delete', none);
      v.disabled('HELP_Button-refresh', none);
    } else if (m.page === 'comments') {
      v.disabled('HELP_Button-submit', !m.commentSubmitOn);
    }
  }

  private row(cells: [number, string][], selected: boolean, onclick: () => void, data: Record<string, string>): HTMLElement {
    const hud = this.host.hud;
    const r = document.createElement('div');
    r.className = 'uia-row cs-row' + (selected ? ' sel' : '');
    Object.assign(r.dataset, data);
    for (const [w, text] of cells) {
      const s = document.createElement('span');
      if (w) s.style.width = w + 'px'; else s.style.flex = '1';
      writeText(hud, s, text, selected ? colorOf(hud, 'Status_Headers', '#9cf') : undefined);
      r.append(s);
    }
    r.addEventListener('click', onclick);
    return r;
  }
}

function fillSelect(s: HTMLSelectElement, names: string[], selected: number) {
  const key = names.join('\n');
  if (s.dataset.names !== key) {
    s.dataset.names = key;
    s.replaceChildren(...names.map((n) => { const o = document.createElement('option'); o.textContent = n; return o; }));
  }
  s.selectedIndex = selected;
}
