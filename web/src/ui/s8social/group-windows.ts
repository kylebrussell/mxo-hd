/**
 * Crew.uia / CrewCreate.uia, Faction.uia / FactionCreate.uia, MissionTeamManagement.uia and DepositWithdraw.uia,
 * as far as mxo-hd's SocialHandler / FCHandler support them (docs/STAGE8-SOCIAL.md):
 *  - crew: create (80 84 name + first recruit; founded when the recruit accepts), recruit (6e 02), leave (71 02),
 *    disband (77 02), captain (75 02), first mate (80 87), kick (72 02), bank (78 02);
 *  - faction: found (7a, a crew captain without a faction), recruit a crew captain (6e 01), leave (71 01), disband
 *    (77 01), rank (80 80), remove a crew (73), bank (78 01);
 *  - team: invite (80 8c), promote (75 03), boot (72 03), leave (71 03), disband (77 03), loot mode (80 90);
 *  - invitations to you (80 88 crew, 6e 01 faction) in MessageBox.uia, answered with 6f.
 */
import * as G from '../../net/game';
import type { TeamFindWindows } from '../parity/team-find-window'; // [parity] PARITY-GAPS #11
import type { FactionPanels } from '../parity/faction-windows'; // [parity] PARITY-GAPS #13
import { FAC_STR, factionView } from '../parity/faction-model';
import * as S from '../../net/social';
import type { Hud } from '../index';
import type { SocialModel } from './model';
import { Win, colorOf, fmtInfo, listIn, row, type WinHost } from './win';
import { amountBox, confirmBox, promptText } from './dialogs';
import { teamMemberColor } from '../uia/list-colors';
import { layoutByRid } from '../parity/mount';
import { BANK_START } from '../parity/faction-model';
import { crewInviteRefusal, inviteBox, inviteWaitText, pendingInvites, sentText } from '../parity/invite-boxes'; // [parity] the stock invitation boxes and lines

export interface GroupCtx { host: WinHost; hud: Hud; model: SocialModel; rpc(b: Uint8Array): void }

const ORGS: Record<number, string> = { 0: 'None', 1: 'Zion', 2: 'Machines', 3: 'Merovingian', 4: 'EPN', 5: 'Cypherites' };
const CREW_CREATE_ORGS = [
  { id: 1, name: 'Zion' },
  { id: 2, name: 'Machines' },
  { id: 3, name: 'Merovingian' },
] as const;
const MAX_CREW_MEMBERS = 12;
const CREW_POPUP_LAYOUT = { rid: 0x020000a1, root: 'Popup_Frame' } as const;

/** The crew window: Crew.uia with a crew, CrewCreate.uia without. */
export class CrewWindow {
  win: Win | null = null;
  create: Win | null = null;
  menu: Win | null = null;
  sel: number | null = null;
  pendingName = '';
  selectedOrg = 1;
  private popupLayout: () => Promise<import('../../formats/uia').UiaLayout | null>;
  constructor(private c: GroupCtx) {
    this.popupLayout = layoutByRid(() => c.host.store, CREW_POPUP_LAYOUT);
  }
  get isOpen() { return !!(this.win?.isOpen || this.create?.isOpen); }

  // ---- actions (also the e2e's entry points)
  /** 80 84: a crew named `name` with `invitee` as its first member; founded when they accept. */
  found(name: string, invitee: string, org = this.selectedOrg) {
    this.c.rpc(S.crewCreateRecord(invitee, name, org));
    this.c.hud.state.sys(sentText('crewCreate', (id) => this.c.hud.data.str(id))); // [parity] 0xaa000003
    this.c.hud.state.changed();
  }
  recruit(handle: string) {
    // [parity] #34 client.dll 0x621a9250's own refusals first: a member already, the 120 s wait, a full crew (12)
    const str = (id: number) => this.c.hud.data.str(id);
    const no = crewInviteRefusal(handle, (this.c.model.crew?.members ?? []).map((m) => m.handle), pendingInvites.seconds(S.GROUP.crew, handle, performance.now()), str);
    if (no) { this.c.hud.state.sys(no); this.c.hud.state.changed(); return; }
    this.c.rpc(S.groupInviteRecord(S.GROUP.crew, handle, this.c.model.crew?.name ?? ''));
    pendingInvites.add(S.GROUP.crew, handle, performance.now());
    this.c.hud.state.sys(sentText('crew', str)); // [parity] 0xaa000004
    this.c.hud.state.changed();
  }
  leave() {
    this.closeMenu();
    this.c.model.localLeave(S.GROUP.crew);
    this.c.rpc(S.groupLeaveRecord(S.GROUP.crew));
  }
  disband() { this.closeMenu(); this.c.rpc(S.groupDisbandRecord(S.GROUP.crew)); }
  kick(charId: number) { this.closeMenu(); this.c.rpc(S.groupKickRecord(S.GROUP.crew, charId)); }
  captain(charId: number) { this.closeMenu(); this.c.rpc(S.groupLeaderRecord(S.GROUP.crew, charId)); }
  firstMate(charId: number) { this.closeMenu(); this.c.rpc(S.firstMateRecord(charId)); }
  bank(amount: number, deposit: boolean) { this.c.rpc(S.bankRecord(2, amount, deposit)); }
  closeMenu() { this.menu?.show(false); }

  async deposit(onOpen?: (w: Win) => void) {
    const total = this.c.hud.state.info;
    const n = await amountBox(this.c.host, {
      title: 'Crew Info Bank Deposit', totalLabel: 'Your Information total:', total,
      amountLabel: 'Amount to deposit:', start: Math.min(total, BANK_START), onOpen,
    });
    if (!n) return false;
    this.bank(n, true);
    return true;
  }
  async withdraw(onOpen?: (w: Win) => void) {
    const total = this.c.model.crew?.money ?? 0;
    const n = await amountBox(this.c.host, {
      title: 'Crew Info Bank Withdraw', totalLabel: 'Info Bank balance:', total,
      amountLabel: 'Amount to withdraw:', start: Math.min(total, BANK_START), onOpen,
    });
    if (!n) return false;
    this.bank(n, false);
    return true;
  }

  async openMemberMenu(member: { charId: number; handle: string }) {
    const crew = this.c.model.crew;
    const me = this.c.hud.state.self.charId;
    if (!crew || crew.captain !== me || member.charId === me) { this.closeMenu(); return []; }
    const isFm = crew.firstMate === member.charId;
    const actions: { id: string; label: string; run: () => void }[] = [
      { id: 'remove', label: 'Remove', run: () => void this.askKick(member) },
      { id: 'captain', label: 'Make Captain', run: () => void this.askCaptain(member) },
      { id: isFm ? 'demote-fm' : 'first-mate', label: isFm ? 'Remove First Mate' : 'Make First Mate', run: () => this.firstMate(isFm ? 0 : member.charId) },
    ];
    const l = await this.popupLayout();
    if (!l) return actions.map((a) => a.id);
    if (!this.menu) {
      this.menu = new Win(this.c.host, 'crew-membermenu', l, [CREW_POPUP_LAYOUT.root]);
      this.menu.view.show('Popup_Icon_More', false);
    }
    const list = this.menu.view.content('Popup_List', 'uia-list s8-list')!;
    list.replaceChildren(...actions.map((a) => {
      const r = row(this.c.hud, a.label, { onclick: () => { this.closeMenu(); a.run(); } });
      r.dataset.action = a.id;
      return r;
    }));
    this.menu.show(true);
    return actions.map((a) => a.id);
  }
  private async askKick(member: { charId: number; handle: string }) {
    if (await confirmBox(this.c.host, 'Crew', `Are you sure you want to remove ${member.handle} from your crew?`)) this.kick(member.charId);
  }
  private async askCaptain(member: { charId: number; handle: string }) {
    if (await confirmBox(this.c.host, 'Crew', `Make ${member.handle} captain of your crew?`)) this.captain(member.charId);
  }

  async toggle(open?: boolean) {
    const v = open ?? !this.isOpen;
    if (!v) { this.win?.show(false); this.create?.show(false); this.closeMenu(); return; }
    await this.sync(true);
  }
  async sync(forceOpen = false) {
    if (!forceOpen && !this.isOpen) return;
    const crew = this.c.model.crew;
    if (crew) {
      this.create?.show(false);
      if (!this.win) {
        const l = await this.c.host.layout('crew'); if (!l) return;
        const w = (this.win = new Win(this.c.host, 'crew', l));
        w.closeOn('Crew_Button_Close');
        w.view.onClick('Crew_Button_Leave', async () => { if (await confirmBox(this.c.host, 'Crew', 'Are you sure you want to leave your crew?')) this.leave(); });
        w.view.onClick('Crew_Button_Disband', async () => { if (await confirmBox(this.c.host, 'Disband', 'Disband your crew?')) this.disband(); });
        w.view.onClick('Crew_Button_Recruit', async () => {
          const target = this.targetName();
          if (target) { this.recruit(target); return; }
          const h = await promptText(this.c.host, 'Recruit a player', '');
          if (h) this.recruit(h);
        });
        w.view.onClick('Crew_Button_Deposit', () => void this.deposit());
        w.view.onClick('Crew_Button_Withdraw', () => void this.withdraw());
      }
      this.win.show(true);
    } else {
      this.win?.show(false);
      this.closeMenu();
      if (!this.create) {
        const l = await this.c.host.layout('crewCreate'); if (!l) return;
        const w = (this.create = new Win(this.c.host, 'crewcreate', l));
        w.closeOn('Crew_Button_Close');
        w.view.onClick('Crew_Button_EditName', async () => { const n = await promptText(this.c.host, 'Crew name', this.pendingName); if (n !== null) { this.pendingName = n; this.render(); } });
        w.view.onClick('Crew_Button_Recruit', async () => {
          if (!this.pendingName) { this.pendingName = (await promptText(this.c.host, 'Crew name', '')) ?? ''; if (!this.pendingName) return; }
          const target = this.targetName();
          const h = target || await promptText(this.c.host, 'Recruit a player to form your crew', '');
          if (h) this.found(this.pendingName, h, this.selectedOrg);
        });
      }
      this.create.show(true);
    }
    this.render();
  }
  private targetName() { const t = this.c.hud.state.target; const e = t != null ? this.c.hud.state.entities.get(t) : undefined; return e?.kind === 'player' ? e.name : ''; }

  render() {
    const { hud, model } = this.c;
    const crew = model.crew;
    const me = hud.state.self.charId;
    if (this.win?.isOpen && crew) {
      const v = this.win.view;
      v.text('Crew_Label_CrewName', crew.name);
      v.text('Crew_Label_Organization', ORGS[crew.org] ?? `org ${crew.org}`);
      const facId = model.faction?.factionId || hud.state.self.factionId;
      v.text('Crew_Label_Faction', model.faction?.name || (facId ? model.factionNames.get(facId) || `faction ${facId}` : '—'));
      v.text('Crew_Label_BankBalance', fmtInfo(crew.money));
      v.text('Crew_Label_Reputation', `${crew.members.length}/${MAX_CREW_MEMBERS}`);
      const list = listIn(this.win, 'Crew_List_Members', 'Crew_Slider_Members');
      const captain = crew.captain === me;
      const firstMate = crew.firstMate === me;
      list.replaceChildren(...crew.members.flatMap((m) => {
        const suffix = m.charId === crew.captain ? ' - C' : m.charId === crew.firstMate ? ' - FM' : '';
        const r = row(hud, m.handle + suffix, { selected: this.sel === m.charId, color: m.online ? undefined : colorOf(hud, 'Text_Disabled', '#888'), onclick: () => { this.sel = m.charId; this.render(); } });
        r.dataset.charId = String(m.charId);
        r.addEventListener('contextmenu', (e) => { e.preventDefault(); void this.openMemberMenu(m); });
        if (this.sel === m.charId && captain && m.charId !== me) {
          const bar = document.createElement('div');
          bar.className = 's8-actions';
          for (const [label, f] of [['Captain', () => this.captain(m.charId)], [m.charId === crew.firstMate ? 'Demote' : 'First Mate', () => this.firstMate(m.charId === crew.firstMate ? 0 : m.charId)], ['Remove', () => this.kick(m.charId)]] as const) {
            const b = hud.skin?.button(label, f, 64, 18) ?? Object.assign(document.createElement('button'), { textContent: label, onclick: f });
            bar.append(b);
          }
          return [r, bar];
        }
        return [r];
      }));
      v.disabled('Crew_Button_Disband', !captain);
      v.disabled('Crew_Button_Withdraw', !(captain || firstMate));
      v.disabled('Crew_Button_Recruit', crew.members.length >= MAX_CREW_MEMBERS);
    }
    if (this.create?.isOpen) {
      const v = this.create.view;
      v.text('Crew_Label_Name', this.pendingName || 'Name your crew (Modify)');
      const orgs = listIn(this.create, 'Crew_List_Organizations', 'Crew_Slider_Organizations');
      orgs.replaceChildren(...CREW_CREATE_ORGS.map((org) => {
        const r = row(hud, org.name, { selected: this.selectedOrg === org.id, onclick: () => { this.selectedOrg = org.id; this.render(); } });
        r.dataset.org = String(org.id);
        return r;
      }));
      v.text('Crew_Label_Organizations', `Organization: ${ORGS[this.selectedOrg] ?? 'Zion'}`);
    }
  }
}

/**
 * The faction window: Faction.uia in a faction, FactionCreate.uia without. [parity] PARITY-GAPS #13: Faction.uia as
 * client.dll's view refreshes it (src/ui/parity/faction-model.ts): the welcome text for your rank, Recruit for a captain
 * with a player targeted, Leave for a captain (asked first), Withdraw for a rank-1 captain, Deposit / Withdraw in
 * DepositWithdraw.uia, More → FactionMembers.uia (src/ui/parity/faction-windows.ts).
 */
export class FactionWindow {
  win: Win | null = null;
  create: Win | null = null;
  pendingName = '';
  constructor(private c: GroupCtx, readonly panels?: FactionPanels) {}
  /** The targeted player's handle (the stock Recruit takes the target). */
  targetPlayer() { const t = this.c.hud.state.target; const e = t != null ? this.c.hud.state.entities.get(t) : undefined; return e?.kind === 'player' && e.name ? e.name : null; }
  /** Leave (FLev): asked first (0xaa00004a), then "Leaving Faction." and 71 01. */
  async askLeave(onOpen?: (w: Win) => void) {
    const p = this.panels;
    if (p && !(await confirmBox(this.c.host, p.str(FAC_STR.faction), p.str(FAC_STR.askLeave), false, { onOpen }))) return false;
    if (p) { this.c.hud.state.sys(p.str(FAC_STR.leaving)); this.c.hud.state.changed(); }
    this.leave();
    return true;
  }
  get isOpen() { return !!(this.win?.isOpen || this.create?.isOpen); }
  found(name: string, invitee = '') { this.c.rpc(S.factionCreateRecord(name, invitee)); }
  recruit(captainHandle: string) {
    // [parity] #34 client.dll 0x621bb8d0: the 120 s wait for a captain already invited
    const str = (id: number) => this.c.hud.data.str(id);
    const wait = pendingInvites.seconds(S.GROUP.faction, captainHandle, performance.now());
    if (wait) { this.c.hud.state.sys(inviteWaitText(wait, captainHandle, str)); this.c.hud.state.changed(); return; }
    this.c.rpc(S.groupInviteRecord(S.GROUP.faction, captainHandle, this.c.model.faction?.name ?? ''));
    pendingInvites.add(S.GROUP.faction, captainHandle, performance.now());
    this.c.hud.state.sys(sentText('faction', str)); this.c.hud.state.changed();
  }
  leave() { this.c.rpc(S.groupLeaveRecord(S.GROUP.faction)); }
  disband() { this.c.rpc(S.groupDisbandRecord(S.GROUP.faction)); }
  bank(amount: number, deposit: boolean) { this.c.rpc(S.bankRecord(1, amount, deposit)); }
  rank(crewId: number, promote: boolean) { this.c.rpc(S.factionRankRecord(crewId, promote)); }

  async toggle(open?: boolean) { const v = open ?? !this.isOpen; if (!v) { this.win?.show(false); this.create?.show(false); return; } await this.sync(true); }
  async sync(forceOpen = false) {
    if (!forceOpen && !this.isOpen) return;
    const f = this.c.model.faction;
    if (f) {
      this.create?.show(false);
      if (!this.win) {
        const l = await this.c.host.layout('faction'); if (!l) return;
        const w = (this.win = new Win(this.c.host, 'faction', l));
        w.closeOn('Faction_Button_Close');
        const p = this.panels;
        w.view.onClick('Faction_Button_Leave', () => void this.askLeave());
        w.view.onClick('Faction_Button_Recruit', async () => {
          const t = this.targetPlayer();
          if (t) this.recruit(t);
          else if (!p) { const h = await promptText(this.c.host, 'Recruit a crew captain', ''); if (h) this.recruit(h); }
        });
        if (p) {
          w.view.onClick('Faction_Button_More', () => void p.open('members'));
          w.view.onClick('Faction_Button_Deposit', () => void p.deposit());
          w.view.onClick('Faction_Button_Withdraw', () => void p.withdraw());
        } else {
          w.view.onClick('Faction_Button_More', async () => { if (await confirmBox(this.c.host, 'Disband', 'Disband the faction? (faction master only)')) this.disband(); });
          w.view.onClick('Faction_Button_Deposit', async () => { const v = await promptText(this.c.host, 'Deposit information', '', true); if (v) this.bank(Number(v), true); });
          w.view.onClick('Faction_Button_Withdraw', async () => { const v = await promptText(this.c.host, 'Withdraw information', '', true); if (v) this.bank(Number(v), false); });
        }
      }
      this.win.show(true);
    } else {
      this.win?.show(false);
      if (!this.create) {
        const l = await this.c.host.layout('factionCreate'); if (!l) return;
        const w = (this.create = new Win(this.c.host, 'factioncreate', l));
        w.closeOn('Faction_Button_Close');
        w.view.onClick('Faction_Button_Name', async () => { const n = await promptText(this.c.host, 'Faction name', this.pendingName); if (n !== null) { this.pendingName = n; this.render(); } });
        w.view.onClick('Faction_Button_Recruit', async () => {
          if (!this.pendingName) { this.pendingName = (await promptText(this.c.host, 'Faction name', '')) ?? ''; if (!this.pendingName) return; }
          const h = await promptText(this.c.host, 'Recruit a crew captain (optional)', '');
          if (h !== null) this.found(this.pendingName, h);
        });
      }
      this.create.show(true);
    }
    this.render();
  }
  render() {
    const { hud, model } = this.c;
    const f = model.faction;
    if (this.win?.isOpen && f) {
      const v = this.win.view;
      v.text('Faction_Label_FactionName', f.name);
      v.text('Faction_Label_Organization', ORGS[f.alignment] ?? `alignment ${f.alignment}`);
      const master = f.crews.find((c) => c.master === f.master);
      v.text('Faction_Label_Leader', master?.masterHandle ?? master?.name ?? `character ${f.master}`);
      v.text('Faction_Label_Balance', fmtInfo(f.money));
      const p = this.panels;
      if (p) {
        const fv = factionView(f, p.me(), !!this.targetPlayer());
        v.text('Faction_Label_Text', p.str(fv.text, hud.state.self.name || 'You', fv.rank));
        v.disabled('Faction_Button_Recruit', !fv.recruit);
        v.disabled('Faction_Button_Leave', !fv.leave);
        v.disabled('Faction_Button_Withdraw', !fv.withdraw);
      } else {
        v.text('Faction_Label_Text', f.crews.map((c) => `${c.name} — ${c.masterHandle}${c.online ? '' : ' (offline)'} — rank ${c.rank}`).join('\n') || 'No crews.');
        v.text('Faction_Button_More', 'Disband');
      }
    }
    this.panels?.render();
    if (this.create?.isOpen) {
      const v = this.create.view;
      v.text('Faction_Label_Name', this.pendingName || 'Name your faction (Modify)');
      v.textParams('Faction_Label_Alignment', model.crew ? ORGS[model.crew.org] ?? 'None' : 'None');
    }
  }
}

/** MissionTeamManagement.uia: the team's members and the leader's tools. */
export class TeamWindow {
  win: Win | null = null;
  sel: number | null = null;
  /** [parity] Find and Seek (src/ui/parity/team-find*.ts); without it the two buttons stay disabled. */
  constructor(private c: GroupCtx, readonly finder?: TeamFindWindows) {}
  get isOpen() { return !!this.win?.isOpen; }
  invite(handle: string) { this.c.hud.send.invite(handle); } // [parity] client.dll's refusals and line (HudSend.invite)
  promote(charId: number) { this.c.rpc(S.groupLeaderRecord(S.GROUP.team, charId)); }
  boot(charId: number) { this.c.rpc(S.groupKickRecord(S.GROUP.team, charId)); }
  leave() { this.c.rpc(S.groupLeaveRecord(S.GROUP.team)); }
  disband() { this.c.rpc(S.groupDisbandRecord(S.GROUP.team)); }
  loot(mode: number) { this.c.rpc(S.lootModeRecord(mode)); }
  async toggle(open?: boolean) {
    const v = open ?? !this.isOpen;
    if (!v) { this.win?.show(false); return; }
    if (!this.win) {
      const l = await this.c.host.layout('team'); if (!l) return;
      const w = (this.win = new Win(this.c.host, 'team', l));
      w.closeOn('MissionBase_Button_Close');
      w.view.onClick('MissionTeam_Button_Invite', async () => {
        const t = this.c.hud.state.target;
        const target = t != null ? this.c.hud.state.entities.get(t) : undefined;
        const targeted = target?.kind === 'player' ? target.name : '';
        if (targeted) { this.invite(targeted); return; }
        const h = await promptText(this.c.host, 'Invite to your team', '');
        if (h) this.invite(h);
      });
      w.view.onClick('MissionTeam_Button_Boot', () => { if (this.sel !== null) this.boot(this.sel); });
      w.view.onClick('MissionTeam_Button_MakeLeader', () => { if (this.sel !== null) this.promote(this.sel); });
      w.view.onClick('MissionTeam_Button_ConfirmLeave', async () => { if (await confirmBox(this.c.host, 'Mission Team', 'Leave your mission team?')) this.leave(); });
      w.view.onClick('MissionTeam_Button_Disband', async () => { if (await confirmBox(this.c.host, 'Mission Team', 'Disband your mission team?')) this.disband(); });
      for (const [n, m] of [['MostDamage', S.LOOT_MODE.kill], ['Alphabetical', S.LOOT_MODE.alpha], ['Random', S.LOOT_MODE.random], ['ByLooter', S.LOOT_MODE.free]] as const) {
        w.view.onClick('MissionTeam_Option_' + n, () => this.loot(m)); w.view.onClick('MissionTeam_Label_' + n, () => this.loot(m));
      }
      const f = this.finder;
      if (f) {
        w.view.onClick('MissionTeam_Button_Find', () => void f.toggle()); // 'MTFd': toggles MissionTeamFind.uia
        w.view.onClick('MissionTeam_Button_Seek', () => f.m.toggleSeek()); // 'MTSk'
      }
      for (const n of [...(f ? [] : ['MissionTeam_Button_Find', 'MissionTeam_Button_Seek']), 'MissionTeam_Toggle_MiniTeam', 'MissionTeam_Toggle_Loot']) w.view.disabled(n, true);
    }
    this.win.show(true);
    this.render();
  }
  render() {
    const w = this.win;
    if (!w?.isOpen) return;
    const { hud, model } = this.c;
    const t = hud.state.team;
    const me = hud.state.self.charId;
    const leader = model.teamLeader ?? t?.leader ?? null;
    w.view.text('MissionBase_Text', t ? `${t.name}\n${t.members.size} member(s)` : 'You are not on a team. Invite a player to form one.');
    const list = listIn(w, 'MissionTeam_List_Members', 'MissionTeam_Slider_Members');
    list.replaceChildren(...[...(t?.members ?? new Map<number, string>())].map(([id, h]) => row(hud, h, { right: id === leader ? 'Leader' : '', selected: this.sel === id, color: colorOf(hud, teamMemberColor(), '#fff'), onclick: () => { this.sel = id; this.render(); } })));
    const lead = !!t && leader === me;
    for (const n of ['MissionTeam_Button_Boot', 'MissionTeam_Button_MakeLeader']) w.view.disabled(n, !lead || this.sel === null || this.sel === me);
    w.view.disabled('MissionTeam_Button_Disband', !lead);
    w.view.disabled('MissionTeam_Button_ConfirmLeave', !t);
    const m = model.lootMode;
    for (const [n, v] of [['MostDamage', 1], ['Alphabetical', 2], ['Random', 3], ['ByLooter', 4]] as const) w.view.checked('MissionTeam_Option_' + n, m === v);
    // While seeking, Seek's text is drawn in Text_Highlighted (client.dll 0x620dc700), else in its own style.
    if (this.finder) {
      const seek = hud.data.str(0x02000071) ?? 'Seek';
      w.view.text('MissionTeam_Button_Seek', seek, this.finder.m.seeking ? colorOf(hud, 'Text_Highlighted', '#ff0') : colorOf(hud, 'Text_Normal', '#fff'));
      w.view.node('MissionTeam_Button_Seek')?.el.classList.toggle('tf-seeking', this.finder.m.seeking);
    }
  }
}

/** Crew and faction invitations to you: a MessageBox each, answered with 6f. */
export class InviteBoxes {
  private shown = 0;
  /** [parity] Team invitations (80 8f, the HUD state's) asked in their box, and each box, to close it when answered elsewhere. */
  private teamBoxes = new Map<object, Win | null>();
  constructor(private c: GroupCtx) {}
  answer(kind: 'crew' | 'faction', inviter: string, accept: boolean) {
    this.c.rpc(S.groupAnswerRecord(kind === 'crew' ? S.GROUP.crew : S.GROUP.faction, inviter, accept));
    this.c.model.invites = this.c.model.invites.filter((i) => !(i.kind === kind && i.inviter === inviter));
  }
  /** [parity] The stock box texts (../parity/invite-boxes.ts), for tests. */
  asked: { kind: 'crew' | 'faction' | 'team'; title: string; text: string; win?: Win }[] = [];
  sync() {
    const str = (id: number) => this.c.hud.data.str(id);
    const list = this.c.model.invites;
    for (; this.shown < list.length; this.shown++) {
      const i = list[this.shown];
      const box = inviteBox(i.kind, i.inviter, i.group, i.org ?? 0, str);
      const rec: (typeof this.asked)[number] = { kind: i.kind, ...box };
      this.asked.push(rec);
      void confirmBox(this.c.host, box.title, box.text, false, { onOpen: (w) => { rec.win = w; } })
        .then((yes) => { if (this.c.model.invites.includes(i)) this.answer(i.kind, i.inviter, yes); });
    }
    // Mission team invitations: the same box (0x621c2da0), answered with the HUD's 6f 03.
    const st = this.c.hud.state;
    for (const inv of st.invites) {
      if (this.teamBoxes.has(inv)) continue;
      const box = inviteBox('team', inv.inviter, inv.team, 0, str);
      const rec: (typeof this.asked)[number] = { kind: 'team', ...box };
      this.asked.push(rec);
      this.teamBoxes.set(inv, null);
      void confirmBox(this.c.host, box.title, box.text, false, { onOpen: (w) => { rec.win = w; this.teamBoxes.set(inv, w); } })
        .then((yes) => { this.teamBoxes.delete(inv); if (st.invites.includes(inv)) this.c.hud.send.answerInvite(inv.inviter, yes); });
    }
    for (const [inv, w] of this.teamBoxes) if (!st.invites.includes(inv as (typeof st.invites)[number])) { w?.show(false); this.teamBoxes.delete(inv); }
  }
}
