/**
 * The stock faction side windows (docs/PARITY-GAPS.md #13; rules in ./faction-model.ts): FactionMembers.uia (Faction.uia's
 * More), FactionStatus.uia and FactionAlignment.uia (each other's Members / Alignment / Status tabs), the crew menu in
 * PopupMenu.uia, the questions in MessageBox.uia and the bank amounts in DepositWithdraw.uia.
 *
 * FactionMembers.uia has no tab buttons of its own in 7.6005 although its view handles FSts / FAln; the web adds two
 * small Status / Alignment buttons in its title bar (ours) so the other two windows can be reached at all.
 */
import type { UiaLayout } from '../../formats/uia';
import type { Hud } from '../index';
import { fillParams } from '../uia/render';
import * as S from '../../net/social';
import type { SocialModel } from '../s8social/model';
import { Win, colorOf, fmtInfo, listIn, row, type WinHost } from '../s8social/win';
import { amountBox, confirmBox } from '../s8social/dialogs';
import { layoutByRid } from './mount';
import { BANK_START, FAC_FALLBACK, FAC_STR, crewMenu, factionView, memberTree, type CrewAction, type FactionCrew, type Me } from './faction-model';

export const FACTION_LAYOUTS = {
  members: { rid: 0x02000021, root: 'Faction_Window_RightBase' },
  status: { rid: 0x0200001f, root: 'Faction_Window_RightBase' },
  alignment: { rid: 0x02000020, root: 'Faction_Window_RightBase' },
  popup: { rid: 0x020000a1, root: 'Popup_Frame' },
} as const;
type Page = 'members' | 'status' | 'alignment';
const TAB: Record<string, Page | 'close'> = { Faction_Button_Members: 'members', Faction_Button_Status: 'status', Faction_Button_Alignment: 'alignment', Faction_Button_Close: 'close', Faction_Button_Close2: 'close' };

const CSS = `
.fac-head { opacity: .9; cursor: default; }
.fac-crew { padding-left: 14px; }
.fac-tabs { position: absolute; display: flex; gap: 2px; pointer-events: auto; }
`;
let cssDone = false;

export interface FactionPanelsDeps { host: WinHost; hud: Hud; model: SocialModel; rpc(b: Uint8Array): void; log?(s: string): void }

export class FactionPanels {
  readonly wins: Partial<Record<Page, Win>> = {};
  page: Page | null = null;
  menu: Win | null = null;
  menuFor: FactionCrew | null = null;
  private layouts: Record<Page | 'popup', () => Promise<UiaLayout | null>>;
  /** Records this window sent (for checks). */
  readonly sent: { what: string; at: number }[] = [];

  constructor(private d: FactionPanelsDeps) {
    if (!cssDone && typeof document !== 'undefined') { const s = document.createElement('style'); s.textContent = CSS; document.head.append(s); cssDone = true; }
    const store = () => d.host.store;
    this.layouts = {
      members: layoutByRid(store, FACTION_LAYOUTS.members), status: layoutByRid(store, FACTION_LAYOUTS.status),
      alignment: layoutByRid(store, FACTION_LAYOUTS.alignment), popup: layoutByRid(store, FACTION_LAYOUTS.popup),
    };
  }

  str(id: number, ...a: (string | number)[]) { const t = this.d.hud.data.str(id) ?? FAC_FALLBACK[id] ?? ''; return a.length ? fillParams(t, ...a) : t; }
  me(): Me { const c = this.d.model.crew; return { charId: this.d.hud.state.self.charId, crewId: c?.crewId ?? 0, captain: c?.captain ?? 0 }; }
  private sys(t: string) { this.d.hud.state.sys(t); this.d.hud.state.changed(); }
  private send(b: Uint8Array, what: string) { this.d.rpc(b); this.sent.push({ what, at: performance.now() }); this.d.log?.(`faction: ${what}`); }
  get isOpen() { return this.page !== null; }

  // ---------------------------------------------------------------- the pages (one at a time, as the views 0xb/0xc/0xd)
  async open(page: Page) {
    const l = await this.layouts[page]();
    if (!l) return false;
    let w = this.wins[page];
    if (!w) {
      w = this.wins[page] = new Win(this.d.host, 'faction-' + page, l, [FACTION_LAYOUTS[page].root]);
      for (const [name, to] of Object.entries(TAB)) if (w.view.has(name)) w.view.onClick(name, () => (to === 'close' ? this.close() : void this.open(to)));
      if (w.view.has('Faction_Button_Disband')) w.view.onClick('Faction_Button_Disband', () => void this.disband());
      if (page === 'status') {
        w.view.onClick('Faction_Button_Deposit', () => void this.deposit());
        w.view.onClick('Faction_Button_Withdraw', () => void this.withdraw());
      }
      if (page === 'members') this.addTabs(w);
    }
    for (const [p, x] of Object.entries(this.wins)) if (p !== page) x?.show(false);
    this.page = page;
    w.show(true);
    this.render();
    return true;
  }
  close() { for (const x of Object.values(this.wins)) x?.show(false); this.closeMenu(); this.page = null; }
  /** Ours: FactionMembers.uia has no tabs; Status and Alignment in its title bar. */
  private addTabs(w: Win) {
    const bar = document.createElement('div');
    bar.className = 'fac-tabs';
    const box = w.view.box;
    Object.assign(bar.style, { left: 575 - box.x + 'px', top: 85 - box.y + 'px' });
    for (const [label, p] of [[this.str(0x010003c1) || 'Status', 'status'], [this.str(0x01000411) || 'Alignment', 'alignment']] as const) {
      const f = () => void this.open(p);
      const b = this.d.hud.skin?.button(label, f, 72, 16) ?? Object.assign(document.createElement('button'), { textContent: label, onclick: f });
      b.dataset.page = p;
      bar.append(b);
    }
    w.view.el.append(bar);
  }

  render() {
    const f = this.d.model.faction;
    if (!f) { if (this.page) this.close(); return; }
    const hud = this.d.hud, me = this.me();
    const m = this.wins.members;
    if (m?.isOpen) {
      const v = m.view;
      v.text('Faction_Label_RightFactionName', f.name);
      v.text('Faction_Label_MemberCount', this.str(FAC_STR.members, f.crews.length));
      const list = listIn(m, 'Faction_Tree_Members', 'Faction_Slider_Members');
      list.replaceChildren(...memberTree(f).flatMap((g) => [
        Object.assign(row(hud, this.str(FAC_STR.rank, g.rank), { color: colorOf(hud, 'Text_List_Header', '#9cf') }), { className: 'uia-row s8-row fac-head' }),
        ...g.crews.map(({ crew, leader }) => {
          const r = row(hud, this.str(leader ? FAC_STR.leaderRow : FAC_STR.crewRow, crew.masterHandle, crew.name), {
            color: crew.online ? colorOf(hud, 'Text_List_Item', '#fff') : colorOf(hud, 'Text_Disabled', '#999'),
          });
          r.classList.add('fac-crew');
          r.dataset.crew = String(crew.crewId);
          r.addEventListener('contextmenu', (e) => { e.preventDefault(); void this.openMenu(crew); });
          return r;
        }),
      ]));
      v.disabled('Faction_Button_Disband', !factionView(f, me, false).withdraw);
    }
    const s = this.wins.status;
    if (s?.isOpen) {
      const v = s.view;
      v.text('Faction_Label_Balance', this.str(FAC_STR.balance, fmtInfo(f.money)));
      const fv = factionView(f, me, false);
      v.disabled('Faction_Button_Withdraw', !fv.withdraw);
      v.disabled('Faction_Button_Disband', !fv.withdraw);
      v.text('Faction_Label_Alignment', f.name);
    }
  }

  // ---------------------------------------------------------------- the crew menu (PopupMenu.uia)
  async openMenu(crew: FactionCrew) {
    const f = this.d.model.faction;
    if (!f) return [];
    const actions = crewMenu(f, this.me(), crew);
    if (!actions.length) { this.closeMenu(); return actions; }
    const l = await this.layouts.popup();
    if (!l) return actions;
    if (!this.menu) { this.menu = new Win(this.d.host, 'faction-crewmenu', l, [FACTION_LAYOUTS.popup.root]); this.menu.view.show('Popup_Icon_More', false); }
    this.menuFor = crew;
    const list = this.menu.view.content('Popup_List', 'uia-list s8-list')!;
    list.replaceChildren(...actions.map((a) => {
      const r = row(this.d.hud, this.str(FAC_STR[a]), { onclick: () => { this.closeMenu(); void this.act(a, crew); } });
      r.dataset.action = a;
      return r;
    }));
    this.menu.show(true);
    return actions;
  }
  closeMenu() { this.menu?.show(false); this.menuFor = null; }
  /** Remove / Promote / Demote, asked first (0xaa0000a3–a5). */
  async act(a: CrewAction, crew: FactionCrew, onOpen?: (w: Win) => void) {
    const ask = a === 'remove' ? FAC_STR.askRemove : a === 'promote' ? FAC_STR.askPromote : FAC_STR.askDemote;
    if (!(await confirmBox(this.d.host, this.str(FAC_STR.faction), this.str(ask, crew.masterHandle), false, { onOpen }))) return false;
    if (a === 'remove') this.send(S.factionRemoveCrewRecord(crew.crewId), `73 remove crew ${crew.crewId}`);
    else this.send(S.factionRankRecord(crew.crewId, a === 'promote'), `80 80 ${a} crew ${crew.crewId}`);
    return true;
  }

  // ---------------------------------------------------------------- disband, the bank
  /** Disband (FDiC): asked first, then "Disbanding Faction." and 77 01. */
  async disband(onOpen?: (w: Win) => void) {
    if (!(await confirmBox(this.d.host, this.str(FAC_STR.faction), this.str(FAC_STR.askDisband), false, { onOpen }))) return false;
    this.sys(this.str(FAC_STR.disbanding));
    this.send(S.groupDisbandRecord(S.GROUP.faction), '77 01 disband');
    return true;
  }
  /** Deposit (DWFD): your information, starting at 100 at most. */
  async deposit(onOpen?: (w: Win) => void) {
    const total = this.d.hud.state.info;
    const n = await amountBox(this.d.host, { title: this.str(FAC_STR.depositTitle), totalLabel: this.str(FAC_STR.depositTotal), total, amountLabel: this.str(FAC_STR.depositAmount), start: Math.min(total, BANK_START), onOpen });
    if (!n) return false;
    this.send(S.bankRecord(1, n, true), `78 01 deposit ${n}`);
    return true;
  }
  /** Withdraw (DWFW): the faction's balance, starting at 100 at most. */
  async withdraw(onOpen?: (w: Win) => void) {
    const total = this.d.model.faction?.money ?? 0;
    const n = await amountBox(this.d.host, { title: this.str(FAC_STR.withdrawTitle), totalLabel: this.str(FAC_STR.withdrawTotal), total, amountLabel: this.str(FAC_STR.withdrawAmount), start: Math.min(total, BANK_START), onOpen });
    if (!n) return false;
    this.send(S.bankRecord(1, n, false), `78 01 withdraw ${n}`);
    return true;
  }
  reset() { this.close(); for (const k of Object.keys(this.wins) as Page[]) delete this.wins[k]; this.menu = null; }
}
