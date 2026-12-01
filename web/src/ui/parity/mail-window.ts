/**
 * Phone > Email in the stock layouts: MAIL_Common.uia is the frame (title, close), and MAIL_Your_Mail.uia (the inbox)
 * or MAIL_Compose_New_Msg.uia (a new message) is drawn in its MAIL_Window area, as the client swaps them.
 *
 * Inbox: the headers (Status / Sender / Subject / Date, each a sort), "Messages: %d/%d (%d shown)", Get Next, the open
 * message's text, its attachments and Take All, Reply, Forward, New, Delete / Undelete, Close. Block Sender, Block All,
 * Reply to All and Mail Permissions have no server behaviour and stay disabled.
 * Compose: To, Subject, the message, $i to attach, attachments (click a bag item to attach it, an attached one to
 * remove it), Send, Clear, Cancel. Save (drafts) has no server behaviour and stays disabled.
 */
import type { UiaLayout } from '../../formats/uia';
import type { InventoryEntry } from '../../net/margin';
import * as M from '../../net/mail';
import { Win, colorOf, row, writeText, type WinHost } from '../s8social/win';
import { layoutTextures, renderUia, type UiaView } from '../uia/render';
import { MAX_ATTACHMENTS, quote, stripMarkup, withQuoteMarkup, type MailModel } from './mail-model';
import type { Named } from '../data';

export const MAIL_LAYOUTS = {
  frame: { rid: 0x020000f1, root: 'MAIL_Window-frame' },
  inbox: { rid: 0x020000f4, root: 'MAIL_LayoutMarker' },
  compose: { rid: 0x020000f2, root: 'MAIL_LayoutMarker' },
} as const;
const YOUR_MAIL = 0x12000030;

/** A list widget's content element, scrolled by its layout slider (../s8social/win.ts listIn, for a bare view). */
function listOf(v: UiaView, list: string, slider: string): HTMLElement {
  const el = v.content(list, 'uia-list s8-list')!;
  if (!el.dataset.bound) { el.dataset.bound = '1'; v.bindScroll(slider, el); }
  return el;
}

export interface MailWindowDeps {
  layout(k: keyof typeof MAIL_LAYOUTS): Promise<UiaLayout | null>;
  named(goid: number): Named;
  str(id: number): string | undefined;
  me(): string;
  bag(): InventoryEntry[];
  info(): number;
  dead(): boolean;
  nearHardline(): boolean;
  ignores(handle: string): boolean;
}

type Sort = 'status' | 'sender' | 'subject' | 'date';
const STATUS_LABEL: Record<number, string> = { 1: 'New', 2: 'Unread', 3: 'Read', 4: 'Deleted' };

export class MailWindow {
  win: Win | null = null;
  mode: 'inbox' | 'compose' = 'inbox';
  inbox: UiaView | null = null;
  compose: UiaView | null = null;
  private body: HTMLTextAreaElement | null = null;
  attached: number[] = [];
  /** The quoted block of a reply or forward, as shown (no markup) and as it is sent. */
  private quoted: { plain: string; marked: string } | null = null;
  private sort: { key: Sort; desc: boolean } = { key: 'date', desc: true };
  constructor(private host: WinHost, private m: MailModel, private d: MailWindowDeps) {
    m.onSent = (ok) => { if (ok && this.mode === 'compose') { this.clearCompose(); this.showInbox(); } };
  }

  get isOpen() { return !!this.win?.isOpen; }

  private async view(k: 'inbox' | 'compose'): Promise<UiaView | null> {
    const have = k === 'inbox' ? this.inbox : this.compose;
    if (have) return have;
    const l = await this.d.layout(k);
    if (!l || !this.win) return null;
    const ctx = this.host.ctx();
    await ctx.art.preload(layoutTextures(l)).catch(() => {});
    const v = renderUia(l, ctx, 's8-mail-' + k, [MAIL_LAYOUTS[k].root]);
    // The frame's view is the containing block of its widgets (design px from its box): the content goes at its own box.
    const frame = this.win.view.box;
    Object.assign(v.el.style, { position: 'absolute', left: v.box.x - frame.x + 'px', top: v.box.y - frame.y + 'px' });
    this.win.view.el.append(v.el);
    if (k === 'inbox') this.bindInbox(v); else this.bindCompose(v);
    if (k === 'inbox') this.inbox = v; else this.compose = v;
    return v;
  }

  async open() {
    if (!this.win) {
      const l = await this.d.layout('frame');
      if (!l) { this.host.hud.state.sys('The Email layouts are not available in this install.'); return; }
      const w = (this.win = new Win(this.host, 'mail', l, [MAIL_LAYOUTS.frame.root]));
      w.view.onClick('MAIL_Button-close', () => this.close());
    }
    this.win.show(true);
    await this.showInbox();
    this.m.refresh();
  }
  close() {
    if (!this.win?.isOpen) return;
    this.m.closeInbox();
    this.win.show(false);
  }
  /** Drop the views (the HUD's context changed); they are built again on the next open. */
  reset() { this.win?.show(false); this.win = null; this.inbox = this.compose = null; this.body = null; }

  async showInbox() {
    this.mode = 'inbox';
    const v = await this.view('inbox');
    this.compose?.el.classList.add('uia-hidden');
    v?.el.classList.remove('uia-hidden');
    this.render();
  }
  async showCompose(fill?: { to: string; subject: string; body: string }) {
    this.mode = 'compose';
    const v = await this.view('compose');
    this.inbox?.el.classList.add('uia-hidden');
    if (!v) return;
    v.el.classList.remove('uia-hidden');
    if (fill) {
      this.input(v, 'MAIL_new_msg_to_input').value = fill.to;
      this.input(v, 'MAIL_new_msg_subject_input').value = fill.subject;
      const plain = stripMarkup(fill.body);
      this.quoted = { plain, marked: fill.body };
      this.body!.value = plain;
      this.body!.setSelectionRange(0, 0);
    }
    this.render();
    (fill?.to ? this.body : this.input(v, 'MAIL_new_msg_to_input'))?.focus();
  }

  private input(v: UiaView, name: string): HTMLInputElement { return v.node(name)!.input as HTMLInputElement; }

  private bindInbox(v: UiaView) {
    const m = this.m;
    v.onClick('MAIL_Button-close_yourmail', () => this.close());
    v.onClick('MAIL_Button-reply_yourmail', () => { if (m.message) void this.showCompose(quote(m.message, this.d.me(), 'reply')); });
    v.onClick('MAIL_Button-forward_yourmail', () => { if (m.message) void this.showCompose(quote(m.message, this.d.me(), 'forward')); });
    v.onClick('MAIL_Button-new_yourmail', () => { this.clearCompose(); void this.showCompose(); });
    v.onClick('MAIL_Button-delete_yourmail', () => m.toggleDelete());
    v.onClick('MAIL_Button-takeall_yourmail', () => m.takeAll());
    v.onClick('MAIL_Button-GetNext', () => m.next());
    for (const [opt, key] of [['MAIL_Option-status_yourmail', 'status'], ['MAIL_Option-sender_yourmail', 'sender'], ['MAIL_Option-subject_yourmail', 'subject'], ['MAIL_Option-date_yourmail', 'date']] as const)
      v.onClick(opt, () => { this.sort = { key, desc: this.sort.key === key ? !this.sort.desc : key === 'date' }; this.render(); });
    for (const b of ['MAIL_Button-blocksender_yourmail', 'MAIL_Button-blockall_yourmail', 'MAIL_Button-permissions_yourmail', 'MAIL_Button-replytoall_yourmail']) v.disabled(b, true);
    v.show('MAIL_Slider-NextQuantity', false);
  }

  private bindCompose(v: UiaView) {
    // The message is many lines: a textarea in the EditText's place.
    const n = v.node('MAIL_message_input')!;
    n.input?.remove();
    const t = (this.body = document.createElement('textarea'));
    t.className = 'uia-input mxo-mail-body';
    Object.assign(t.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', resize: 'none', background: 'transparent', border: '0', outline: '0', color: '#fff', padding: '2px 4px', font: 'inherit', pointerEvents: 'auto' });
    t.maxLength = 4000;
    n.el.append(t);
    this.input(v, 'MAIL_new_msg_info_input').inputMode = 'numeric';
    v.onClick('MAIL_Button-send_newmsg', () => this.send());
    v.onClick('MAIL_Button-cancel_newmsg', () => { this.clearCompose(); void this.showInbox(); });
    v.onClick('CUIButton-1', () => this.clearCompose()); // Clear
    v.disabled('CUIButton-0', true); // Save: no drafts on the server
    v.text('MAIL_new_msg_cost', '0');
  }

  clearCompose() {
    this.quoted = null;
    const v = this.compose;
    this.attached = [];
    if (!v) return;
    for (const f of ['MAIL_new_msg_to_input', 'MAIL_new_msg_subject_input', 'MAIL_new_msg_info_input']) this.input(v, f).value = '';
    if (this.body) this.body.value = '';
    this.render();
  }

  /** Why the compose window refused the last Send itself (the client's line), or null when it went to the server. */
  refused: string | null = null;
  send() {
    const v = this.compose;
    if (!v || this.m.sending) return;
    const info = Math.max(0, Math.floor(Number(this.input(v, 'MAIL_new_msg_info_input').value.replace(/[^\d]/g, '') || 0)));
    this.refused = this.m.send({
      to: this.input(v, 'MAIL_new_msg_to_input').value, subject: this.input(v, 'MAIL_new_msg_subject_input').value,
      body: withQuoteMarkup(this.body?.value ?? '', this.quoted), info, slots: [...this.attached],
    }, { info: this.d.info(), dead: this.d.dead(), nearHardline: this.d.nearHardline(), ignores: (h) => this.d.ignores(h) });
    this.render();
  }

  render() {
    if (!this.win?.isOpen) return;
    this.win.view.text('MAIL_Title', this.mode === 'inbox' ? this.d.str(YOUR_MAIL) ?? 'Your Mail' : this.d.str(0x01000200) ?? 'Email');
    if (this.mode === 'inbox' && this.inbox) this.renderInbox(this.inbox);
    if (this.mode === 'compose' && this.compose) this.renderCompose(this.compose);
  }

  private sorted(): M.MailHeader[] {
    const { key, desc } = this.sort;
    const val = (h: M.MailHeader) => (key === 'status' ? h.status : key === 'sender' ? M.handleOf(h.sender).toLowerCase() : key === 'subject' ? h.subject.toLowerCase() : h.sentTime);
    return [...this.m.headers].sort((a, b) => { const x = val(a), y = val(b); const c = x < y ? -1 : x > y ? 1 : b.id - a.id; return desc ? -c : c; });
  }

  private renderInbox(v: UiaView) {
    const hud = this.host.hud, m = this.m;
    const list = listOf(v, 'MAIL_yourmail_list', 'CUISlider-2');
    const cols = [65, 129, 303, 0];
    list.replaceChildren(...this.sorted().map((h) => {
      const r = document.createElement('div');
      r.className = 'uia-row s8-row mxo-mail-row' + (m.selected === h.id ? ' sel' : '');
      r.dataset.mailId = String(h.id);
      const dim = h.status === M.STATUS.deleted ? colorOf(hud, 'Text_Disabled', '#888') : h.status === M.STATUS.new ? colorOf(hud, 'Status_Headers', '#9cf') : undefined;
      const cells = [STATUS_LABEL[h.status] ?? '', M.handleOf(h.sender), h.subject, new Date(h.sentTime * 1000).toLocaleString()];
      cells.forEach((c, i) => { const s = document.createElement('span'); Object.assign(s.style, cols[i] ? { width: cols[i] + 'px', flex: 'none', overflow: 'hidden', whiteSpace: 'nowrap' } : { flex: '1', overflow: 'hidden', whiteSpace: 'nowrap' }); writeText(hud, s, c, dim); r.append(s); });
      r.addEventListener('click', () => m.read(h.id));
      return r;
    }));
    v.textParams('MAIL_Label-Usage', m.total, m.limit, m.headers.length);
    v.textParams('MAIL_Button-GetNext', 50);
    v.disabled('MAIL_Button-GetNext', !m.more || m.listing);
    const msg = m.message && m.message.id === m.selected ? m.message : null;
    v.text('MAIL_message_text', msg ? msg.body : '');
    v.text('MAIL_yourmail_to', msg ? `${M.handleOf(msg.sender)} → ${this.d.me()}` : '');
    const att = listOf(v, 'MAIL_attachments_list', 'MAIL_attachments_slider');
    att.replaceChildren(...(msg?.items ?? []).map((it) => { const n = this.d.named(it.classData); const count = it.instanceData & 0xffff; return row(hud, `${n.name}${count > 1 ? ' ×' + count : ''}`, { icon: n.icon, title: n.description }); }));
    const sel = m.headers.find((h) => h.id === m.selected);
    v.text('MAIL_Button-delete_yourmail', sel?.status === M.STATUS.deleted ? 'Undelete' : 'Delete');
    v.disabled('MAIL_Button-delete_yourmail', !sel);
    v.disabled('MAIL_Button-reply_yourmail', !msg);
    v.disabled('MAIL_Button-forward_yourmail', !msg);
    v.disabled('MAIL_Button-takeall_yourmail', !msg?.items.length || m.claiming);
  }

  private renderCompose(v: UiaView) {
    const hud = this.host.hud;
    const att = listOf(v, 'MAIL_attachments_list', 'MAIL_attachments_slider');
    const bag = this.d.bag();
    this.attached = this.attached.filter((s) => bag.some((i) => i.slot === s));
    const rows: HTMLElement[] = [];
    for (const s of this.attached) {
      const it = bag.find((i) => i.slot === s)!, n = this.d.named(it.goid);
      rows.push(row(hud, `${n.name}${it.count > 1 ? ' ×' + it.count : ''}`, { icon: n.icon, title: 'Remove Attachment', selected: true, onclick: () => { this.attached = this.attached.filter((x) => x !== s); this.render(); } }));
    }
    if (this.attached.length < MAX_ATTACHMENTS) {
      const head = document.createElement('div'); head.className = 's8-head'; writeText(hud, head, 'Your items', colorOf(hud, 'Status_Headers', '#9cf')); rows.push(head);
      for (const it of bag) if (!this.attached.includes(it.slot)) {
        const n = this.d.named(it.goid);
        const r = row(hud, `${n.name}${it.count > 1 ? ' ×' + it.count : ''}`, { icon: n.icon, title: n.description, color: colorOf(hud, 'Text_Disabled', '#aaa'), onclick: () => { this.attached.push(it.slot); this.render(); } });
        r.dataset.slot = String(it.slot);
        rows.push(r);
      }
    }
    att.replaceChildren(...rows);
    v.disabled('MAIL_Button-send_newmsg', this.m.sending);
  }
}
