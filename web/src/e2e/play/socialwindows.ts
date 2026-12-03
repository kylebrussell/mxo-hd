/**
 * ?e2e=socialwindows: live end-to-end parity check for the web Crew, Faction, and Mission Team windows,
 * stock OK refusal MessageBox dialogs (6f 01/02/03, 80 85, 80 81), observer CrewID/FactionID/MissionTeamID
 * view updates, and live nameplate tags (<FactionName> + friendly tint).
 *
 * Uses the disposable DevServer (WebRunner + WebScout iframe + WebWatcher observer):
 *  1. CrewCreate.uia: 3 selectable orgs (Zion/Machines/Merovingian), Machines low-rep refusal (80 85 0x1800000b) OK box,
 *     WebWatcher target low-rep refusal (80 85 0x0d000028) OK box, Zion crew founded with WebScout -> live friendly nameplate.
 *  2. Crew.uia: " - C" / " - FM" labels, right-click PopupMenu.uia, First Mate Withdraw enablement, crew invite low-rep
 *     refusal (6f 02 0x0d000028) OK box, Remove member (72 02 -> 77 02 on removed member, NO bogus "booted from your team"
 *     line, nameplate reverts to neutral live).
 *  3. Faction.uia / FactionMembers.uia: re-recruit WebScout -> found faction -> live "<FactionName>" nameplate tag on
 *     WebScout -> non-captain faction invite refusal (6f 01 0x0d000010) OK box -> WebScout Leave Crew (71 02) clears
 *     WebScout's crew+faction locally and clears WebScout's nameplate tag & friendly tint live -> Disband faction & crew.
 *  4. MissionTeamManagement.uia: invite WebScout -> accept -> promote WebScout (75 03) updates leader & buttons live ->
 *     disband (77 03) clears team roster on both clients and reverts nameplate to neutral.
 */
import type { PlayE2e } from '../registry';
import type { SocialMount } from '../../ui/s8social/mount';
import type { Hud } from '../../ui/index';
import type { Plate } from '../../game/nameplates';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 15000, every = 100): Promise<T> {
  const t0 = performance.now();
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(every);
  }
}
const click = (el: HTMLElement | undefined | null, what: string) => {
  if (!el) throw new Error('no widget ' + what);
  el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
};

const run: PlayE2e = async ({ hud, log, play }) => {
  const social = await until(() => play.social() as SocialMount | undefined, 'social mount', 20000);
  const mp = (window as any).mxoPlay;
  const st = hud.state, m = social.model;
  const r: Record<string, any> = {};
  const tag = Date.now().toString(36).slice(-5);

  const dismissLastRefusal = async (beforeCount: number, what: string) => {
    const d = await until(() => (social.refusalDialogs.length > beforeCount ? social.refusalDialogs[social.refusalDialogs.length - 1] : null), what, 10000);
    await until(() => d.win?.view.node('MB_Button_OK')?.el, `${what} OK button`, 4000);
    click(d.win!.view.node('MB_Button_OK')!.el, `${what} OK`);
    await until(() => d.dismissed, `${what} dismissed`, 4000);
    return { title: d.title, text: d.text, status: '0x' + (d.status >>> 0).toString(16).padStart(8, '0') };
  };

  // Spawn WebScout in a hidden iframe on the same disposable server.
  const proxyUrl = (document.getElementById('url') as HTMLInputElement | null)?.value ?? '';
  const frame = document.createElement('iframe');
  Object.assign(frame.style, { position: 'fixed', right: '8px', bottom: '8px', width: '480px', height: '300px', zIndex: '50', border: '1px solid #3f3', background: '#000' });
  frame.src = `${location.pathname}?auto&char=WebScout&combat=0&proxy=${encodeURIComponent(proxyUrl)}`;
  document.body.append(frame);

  let P: { win: any; social: SocialMount; hud: Hud } | null = null;
  try {
    const pwin = await until(
      () => (frame.contentWindow as any)?.mxoSocial && (frame.contentWindow as any)?.mxoHud?.state.self.name === 'WebScout' && (frame.contentWindow as any)?.mxoHud?.skin && (frame.contentWindow as any),
      'WebScout in world (with UIA skin)', 120000, 500,
    );
    P = { win: pwin, social: pwin.mxoSocial as SocialMount, hud: pwin.mxoHud as Hud };
    const pst = P.hud.state, pm = P.social.model;
    const me = st.self.charId, scoutId = pst.self.charId;

    // Stand WebScout right beside WebRunner (in view and on screen).
    const feet = mp.state?.feet ?? st.self.pos ?? [17020, 495, 2693];
    await pwin.mxoPlay.walkTo(feet[0] + 120, feet[2] + 60).catch(() => null);
    const scoutEnt = await until(() => [...st.entities.values()].find((e) => e.kind === 'player' && e.name === 'WebScout'), 'WebRunner sees WebScout', 20000);
    const scoutView = scoutEnt.view;
    const plateOf = (view: number): Plate | undefined => (mp.framePlates as Map<number, Plate> | undefined)?.get(view);

    // Clean any leftover groups from a prior run on the same server.
    if (m.faction) { social.faction.disband(); await until(() => !m.faction, 'clean leftover faction', 8000); }
    if (m.crew) { if (m.crew.captain === me) social.crew.disband(); else social.crew.leave(); await until(() => !m.crew, 'clean leftover crew', 8000); }
    if (pm.crew) { if (pm.crew.captain === scoutId) P.social.crew.disband(); else P.social.crew.leave(); await until(() => !pm.crew, 'clean scout crew', 8000).catch(() => null); }
    if (st.team) { social.team.leave(); await until(() => !st.team, 'clean leftover team', 8000).catch(() => null); }

    // 1. CrewCreate.uia: 3 selectable orgs + real server refusal OK dialogs (80 85 0x1800000b & 0x0d000028) + Zion create.
    await social.crew.toggle(true);
    const createEl = social.crew.create!.view.el;
    const orgRows = [...createEl.querySelectorAll<HTMLElement>('[data-org]')].map((el) => ({ org: el.dataset.org, text: el.textContent?.trim() }));
    // Select Machines (org=2): WebRunner has repMachine=0 -> 80 85 0x1800000b OK dialog
    click(createEl.querySelector<HTMLElement>('[data-org="2"]'), 'Machines org row');
    let dlgMark = social.refusalDialogs.length;
    social.crew.found(`Mach${tag}`, 'WebScout');
    const machinesRefusal = await dismissLastRefusal(dlgMark, 'Machines low-rep crew create refusal');

    // Select Zion (org=1) targeting WebWatcher (repZion=0) -> 80 85 0x0d000028 OK dialog
    click(createEl.querySelector<HTMLElement>('[data-org="1"]'), 'Zion org row');
    dlgMark = social.refusalDialogs.length;
    social.crew.found(`LowR${tag}`, 'WebWatcher');
    const targetRepRefusal = await dismissLastRefusal(dlgMark, 'WebWatcher target low-rep crew create refusal');

    // Create Zion crew with WebScout (repZion=100) -> succeeds!
    const crewName = `SocW${tag}`;
    social.crew.found(crewName, 'WebScout');
    await until(() => pm.invites.find((i) => i.kind === 'crew'), 'WebScout receives 80 88 crew invite', 10000);
    P.social.invites.answer('crew', 'WebRunner', true);
    await until(() => m.crew && m.crew.members.length === 2 && pm.crew && pm.crew.members.length === 2, 'Crew founded on both', 10000);
    await until(() => social.crew.win?.isOpen, 'Crew.uia opened on founder', 5000);
    await P.social.crew.toggle(true);

    const crewView = social.crew.win!.view;
    const scoutCrewView = P.social.crew.win!.view;
    const memberLabels = [...crewView.el.querySelectorAll<HTMLElement>('[data-char-id]')].map((el) => el.textContent?.trim());
    const scoutPlateInCrew = await until(() => {
      const p = plateOf(scoutView);
      return p && p.relation === 'friendly' ? { text: p.text, relation: p.relation } : null;
    }, 'WebScout nameplate friendly via CrewID', 8000);
    r.crewCreate = {
      orgCount: orgRows.length,
      machinesRefusal,
      targetRepRefusal,
      crewName: m.crew!.name,
      orgLabel: crewView.node('Crew_Label_Organization')?.el.textContent?.trim(),
      memberLabels,
      captainWithdrawOn: !crewView.node('Crew_Button_Withdraw')?.el.classList.contains('off'),
      memberWithdrawOff: !!scoutCrewView.node('Crew_Button_Withdraw')?.el.classList.contains('off'),
      scoutPlateInCrew,
    };
    log(`socialwindows crewCreate: ${JSON.stringify(r.crewCreate)}`);

    // 2. Crew.uia right-click PopupMenu.uia + First Mate Withdraw enable + 6f 02 low-rep refusal + Remove (72 02 -> 77 02).
    const scoutRow = crewView.el.querySelector<HTMLElement>(`[data-char-id="${scoutId}"]`);
    const menuActions = await social.crew.openMemberMenu({ charId: scoutId, handle: 'WebScout' });
    social.crew.closeMenu();
    social.crew.firstMate(scoutId);
    await until(() => m.crew?.firstMate === scoutId && pm.crew?.firstMate === scoutId, 'First Mate set (80 87)', 8000);
    await sleep(100);
    const fmWithdrawOn = !P.social.crew.win!.view.node('Crew_Button_Withdraw')?.el.classList.contains('off');
    const fmLabel = crewView.el.querySelector<HTMLElement>(`[data-char-id="${scoutId}"]`)?.textContent?.trim();

    // Crew invite refusal: recruit WebWatcher (repZion=0) -> 6f 02 0x0d000028 OK dialog
    dlgMark = social.refusalDialogs.length;
    social.crew.recruit('WebWatcher');
    const crewInviteRefusal = await dismissLastRefusal(dlgMark, 'Crew invite low-rep refusal (6f 02)');

    // Remove WebScout -> WebScout gets 77 02 (NO "booted from your team"), nameplate reverts to neutral
    const scoutNoticeMark = pm.notices.length;
    social.crew.kick(scoutId);
    await until(() => !pm.crew && m.crew && m.crew.members.length === 1 && m.crew.firstMate === 0, 'WebScout removed & FM cleared', 8000);
    const scoutRemoveNotices = pm.notices.slice(scoutNoticeMark).map((n) => n.text);
    const scoutPlateAfterRemove = await until(() => {
      const p = plateOf(scoutView);
      return p && p.relation === 'neutral' ? { text: p.text, relation: p.relation } : null;
    }, 'WebScout nameplate reverts to neutral after remove', 8000);
    r.crewLifecycle = {
      hadScoutRow: !!scoutRow,
      menuActions,
      fmLabel,
      fmWithdrawOn,
      crewInviteRefusal,
      scoutRemoveNotices,
      noBogusTeamBootLine: !scoutRemoveNotices.some((t) => t.toLowerCase().includes('booted from your team')),
      scoutPlateAfterRemove,
    };
    log(`socialwindows crewLifecycle: ${JSON.stringify(r.crewLifecycle)}`);

    // 3. Re-recruit WebScout -> Found faction -> live "<FactionName>" nameplate tag -> 6f 01 refusal -> WebScout Leave Crew (71 02) -> Disband.
    social.crew.recruit('WebScout');
    await until(() => pm.invites.find((i) => i.kind === 'crew'), 'WebScout receives crew re-invite', 8000);
    P.social.invites.answer('crew', 'WebRunner', true);
    await until(() => m.crew?.members.length === 2 && pm.crew?.members.length === 2, 'WebScout rejoined crew', 8000);

    const facName = `FacW${tag}`;
    await social.faction.toggle(true);
    social.faction.found(facName);
    await until(() => m.faction?.name === facName && pm.faction?.name === facName, 'Faction founded on both (7c)', 10000);
    const scoutPlateInFaction = await until(() => {
      const p = plateOf(scoutView);
      return p && p.text.includes(`<${facName}>`) && p.relation === 'friendly' ? { text: p.text, relation: p.relation } : null;
    }, `WebScout nameplate shows <${facName}> live`, 10000);

    // Faction invite refusal: invite non-captain WebWatcher -> 6f 01 0x0d000010 OK dialog
    dlgMark = social.refusalDialogs.length;
    social.faction.recruit('WebWatcher');
    const facInviteRefusal = await dismissLastRefusal(dlgMark, 'Faction non-captain invite refusal (6f 01)');

    // Open FactionMembers.uia and verify leader row + rank headers
    await social.faction.panels!.open('members');
    const membersEl = social.faction.panels!.wins.members!.view.el;
    const facRankHeads = [...membersEl.querySelectorAll('.fac-head')].map((e) => e.textContent?.trim());
    const facCrewRows = [...membersEl.querySelectorAll('.fac-crew')].map((e) => e.textContent?.trim());

    // WebScout leaves crew (71 02): localLeave clears WebScout's crew+faction immediately, WebRunner sees 72 02,
    // and WebScout's nameplate drops <FacName> & reverts to neutral live!
    P.social.crew.leave();
    await until(() => !pm.crew && !pm.faction && m.crew?.members.length === 1, 'WebScout left crew (71 02)', 8000);
    const scoutPlateAfterLeave = await until(() => {
      const p = plateOf(scoutView);
      return p && !p.text.includes(`<${facName}>`) && p.relation === 'neutral' ? { text: p.text, relation: p.relation } : null;
    }, 'WebScout nameplate clears faction tag & tint on crew leave', 8000);

    // Disband faction (77 01) and crew (77 02) cleanly
    social.faction.disband();
    await until(() => !m.faction, 'Faction disbanded (77 01)', 8000);
    social.crew.disband();
    await until(() => !m.crew, 'Crew disbanded (77 02)', 8000);
    await social.faction.toggle(false);
    await social.crew.toggle(false);
    await P.social.crew.toggle(false);
    r.factionLifecycle = {
      facName,
      scoutPlateInFaction,
      facInviteRefusal,
      facRankHeadCount: facRankHeads.length,
      facCrewRows,
      scoutPlateAfterLeave,
      disbandedClean: !m.faction && !m.crew,
    };
    log(`socialwindows factionLifecycle: ${JSON.stringify(r.factionLifecycle)}`);

    // 4. Mission Team window: invite -> accept -> promote (75 03) -> disband (77 03) clears both clients.
    await social.team.toggle(true);
    await P.social.team.toggle(true);
    social.team.invite('WebScout');
    await until(() => pst.invites.length > 0, 'WebScout receives team invite (80 8f)', 8000);
    P.hud.send.answerInvite('WebRunner', true);
    await until(() => st.team && st.team.members.size === 2 && pst.team && pst.team.members.size === 2, 'Team formed on both', 8000);
    const scoutPlateInTeam = await until(() => {
      const p = plateOf(scoutView);
      return p && p.relation === 'friendly' ? { text: p.text, relation: p.relation } : null;
    }, 'WebScout nameplate friendly in Mission Team', 8000);

    social.team.promote(scoutId);
    await until(() => st.team?.leader === scoutId && pst.team?.leader === scoutId, 'WebScout promoted to team leader (75 03)', 8000);
    await sleep(100);
    const runnerDisbandOffAfterPromote = !!social.team.win!.view.node('MissionTeam_Button_Disband')?.el.classList.contains('off');
    const scoutDisbandOnAfterPromote = !P.social.team.win!.view.node('MissionTeam_Button_Disband')?.el.classList.contains('off');

    P.social.team.disband();
    await until(() => !st.team && !pst.team, 'Team disbanded on both (77 03)', 8000);
    const scoutPlateAfterTeamDisband = await until(() => {
      const p = plateOf(scoutView);
      return p && p.relation === 'neutral' ? { text: p.text, relation: p.relation } : null;
    }, 'WebScout nameplate neutral after team disband', 8000);
    await social.team.toggle(false);
    await P.social.team.toggle(false);
    r.teamLifecycle = {
      scoutPlateInTeam,
      runnerDisbandOffAfterPromote,
      scoutDisbandOnAfterPromote,
      clearedBoth: !st.team && !pst.team,
      scoutPlateAfterTeamDisband,
    };
    log(`socialwindows teamLifecycle: ${JSON.stringify(r.teamLifecycle)}`);

    const pass = r.crewCreate.orgCount === 3
      && r.crewCreate.machinesRefusal.status === '0x1800000b'
      && r.crewCreate.targetRepRefusal.status === '0x0d000028'
      && r.crewCreate.captainWithdrawOn && r.crewCreate.memberWithdrawOff
      && r.crewCreate.scoutPlateInCrew.relation === 'friendly'
      && r.crewLifecycle.menuActions.includes('remove') && r.crewLifecycle.fmWithdrawOn
      && r.crewLifecycle.crewInviteRefusal.status === '0x0d000028'
      && r.crewLifecycle.noBogusTeamBootLine
      && r.crewLifecycle.scoutPlateAfterRemove.relation === 'neutral'
      && r.factionLifecycle.scoutPlateInFaction.text.includes(`<${facName}>`)
      && r.factionLifecycle.facInviteRefusal.status === '0x0d000010'
      && r.factionLifecycle.facRankHeadCount === 5
      && r.factionLifecycle.scoutPlateAfterLeave.relation === 'neutral'
      && r.factionLifecycle.disbandedClean
      && r.teamLifecycle.runnerDisbandOffAfterPromote && r.teamLifecycle.scoutDisbandOnAfterPromote
      && r.teamLifecycle.clearedBoth
      && r.teamLifecycle.scoutPlateAfterTeamDisband.relation === 'neutral';
    return { pass, ...r };
  } finally {
    frame.remove();
  }
};

export default run;
