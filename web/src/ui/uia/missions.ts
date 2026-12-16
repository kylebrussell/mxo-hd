/**
 * Missions, contacts, dialogue and objectives in the client's own layouts (Stage 8 lane B; docs/STAGE8-MISSIONS.md).
 * A .uia HUD module (./modules.ts) over MissionState (src/game/missions.ts), so every panel shows server traffic only:
 *
 *   MissionContact.uia + ContactListItem.uia   the Contacts List: org contacts the intro mask allows, contacts met; Call
 *   MissionSelection.uia                       the contact's offers (Critical / Standard), the selected mission's details
 *   MissionMoreInfo.uia                        "Confirm your mission parameters": distances, Accept / Decline
 *   MissionStatus.uia                          the active mission: Status (briefing, waypoints), Objectives, Log; Abort
 *   MiniObjectives.uia                         the objectives tracker, with the distance to each waypoint
 *   Compass.uia Transient_Frame                dialogue (80 a1): portrait, speaker, line; queued, click to go on
 *   PopupMenu.uia                              the mission NPC / object menu: Talk, Get, Give, Open, Hack, Take …
 *   MessageBox.uia                             the mission summary (80 a2), the abort question, the server's 81 8f prompts
 *   Container.uia                              a container's loot (81 19): Take All, Close
 *   EventMessage.uia                           the level-up notice beside the compass
 *
 * Every label is the client's own string (stringtable_client) where it has one; ids are listed in STR.
 */
import { h } from '../dom';
import type { UiaLayout } from '../../formats/uia';
import { richText, UiaView } from './render';
import { MarkerCanvas, systemLabel, type MarkerDraw } from './marker-canvas';
import { trackedObjectives } from '../../game/mission-guide';
import { uiScale } from '../prefs';
import { registerUiaModule, type UiaModuleHost, type UiaModuleInstance } from './modules';
import { missionsOf, type MissionState, type MissionNpc, type ObjectiveRow, type MissionEvent } from '../../game/missions';
import { ORGS, type Contact } from '../../game/contacts';
import * as M from '../../net/mission';

/** Client strings used here (stringtable_client). */
export const STR = {
  call: 0x01000119, abort: 0x010003c2, availableMissions: 0x010003ba, status: 0x010003c1, log: 0x0200006b, objectives: 0x02000112,
  contactsList: 0x020000f3, critical: 0x020000cd, standard: 0x020000ce, noMissions: 0x020000d4,
  distanceFirst: 0x26000017, distance: 0x020000f4, totalDistance: 0x02000102, confirm: 0x02000107, summary: 0x02000113,
  completed: 0x7c00000f, failed: 0x7c00001e, payment: 0x0200010a, leaveNow: 0x2600000a, abortSure: 0xaa0000bd,
  meters: 0xb200004e, outOfRange: 0x3a00003f, levelUp: 0x60000089,
  talk: 0x01000031, get: 0x01000046, give: 0x01000035, open: 0x01000033, hack: 0x01000047, take: 0x0100001b, put: 0x01000045, use: 0x01000004, loot: 0x0200006e,
} as const;

const USE_LABEL: Record<M.UseName, number> = { talk: STR.talk, get: STR.get, give: STR.give, open: STR.open, hack: STR.hack, take: STR.take, put: STR.put, use: STR.use };
/** The layouts this module adds to the HUD's (rezmap rids of layouts/800x600/<file>.uia). */
const LAYOUTS = [
  { key: 'missionContact', rid: 0x6a000001, file: 'MissionContact', root: 'Msn_Base' },
  { key: 'contactItem', rid: 0x020000a2, file: 'ContactListItem', root: 'Window' },
  { key: 'missionMoreInfo', rid: 0x02000029, file: 'MissionMoreInfo', root: 'Msn_Base' },
  { key: 'miniObjectives', rid: 0x020000bc, file: 'MiniObjectives', root: 'MiniObj_Frame' },
  { key: 'popupMenu', rid: 0x020000a1, file: 'PopupMenu', root: 'Popup_Frame' },
  { key: 'messageBox', rid: 0x02000098, file: 'MessageBox', root: 'MB_BG' },
  { key: 'container', rid: 0x0200004b, file: 'Container', root: 'Container_BG' },
  { key: 'eventMessage', rid: 0xc00000e7, file: 'EventMessage', root: 'event_message' },
];

type Page = 'contacts' | 'select' | 'more';

/** Map north is +Z, east is +X. Give a bearing even if the marker is behind the camera. */
export function objectiveDirection(dx: number, dz: number) {
  if (Math.hypot(dx, dz) < 200) return '';
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][(Math.round(Math.atan2(dx, dz) * 4 / Math.PI) + 8) % 8];
}
type V3 = [number, number, number];

/** How long a dialogue line stays up: 4 s plus 55 ms a character, at most 16 s (ours; retail's pacing is not captured). */
export const lineSeconds = (text: string) => Math.min(16, 4 + text.length * 0.055);
/** Metres between two world points (world units are centimetres), on the ground plane. */
/** [parity] #26 waypoints that aren't a mission's (the Operator's /hardline one), drawn like the mission's. */
export const extraWaypoints = new Map<string, { pos: V3 }>();
/** Within this many metres a waypoint outside a mission counts as reached and goes (a web choice: client.dll's rule isn't traced). */
export const EXTRA_WAYPOINT_REACHED_M = 3;
export const metres = (a: V3 | null | undefined, b: V3 | null | undefined) => (a && b ? Math.hypot(a[0] - b[0], a[2] - b[2]) / 100 : NaN);

let cssDone = false;
const CSS = `
.msn-rows { padding: 2px; }
.msn-row { display: flex; align-items: center; gap: 4px; padding: 1px 4px; cursor: pointer; text-shadow: 0 0 2px #000; }
.msn-row:hover { background: rgba(64, 255, 64, .12); } .msn-row.sel { background: rgba(64, 255, 64, .25); }
.msn-head { padding: 3px 2px 1px; cursor: default; }
.msn-obj { display: flex; gap: 4px; align-items: flex-start; padding: 1px 2px; }
.msn-obj .msn-tick { flex: none; width: 10px; }
.msn-done { opacity: .55; }
.msn-portrait { background: center / 100% 100% no-repeat; }
.msn-marker { position: fixed; transform: translate(-50%, -100%); pointer-events: none; z-index: 9; text-align: center; zoom: var(--mxo-ui-scale, 1); }
.msn-marker i { display: block; width: 14px; height: 14px; margin: 0 auto 2px; border: 2px solid #ffe070; transform: rotate(45deg); box-shadow: 0 0 6px #ffb020; background: rgba(255, 224, 112, .25); }
.msn-marker.off i { border-color: #8cf; box-shadow: 0 0 6px #48f; }
.msn-marker span { background: #03100bce; border-radius: 3px; padding: 1px 5px; display: inline-block; }
.msn-dialogue { font: 14px/1.28 system-ui, sans-serif; white-space: pre-wrap; color: #bbffcd; overflow-wrap: anywhere; scrollbar-width: thin; }
.msn-blink { animation: msn-blink 1s ease-in-out infinite; } @keyframes msn-blink { 50% { opacity: .35; } }
.msn-boxbtns { position: absolute; inset: auto 0 6px 0; display: flex; justify-content: center; gap: 6px; pointer-events: auto; }
`;

function build(host: UiaModuleHost): UiaModuleInstance {
  if (!cssDone) { document.head.append(h('style', {}, CSS)); cssDone = true; }
  const { core } = host;
  const ms: MissionState = missionsOf(core.client);
  if (core.game.store) void ms.loadSponsors((p) => core.game.store!.readPath(p));
  const S = (id: number, ...a: (string | number)[]) => host.str(id, ...a);
  const col = (n: string, f = '#fff') => host.color(n, f);
  const cleanups: (() => void)[] = [];

  // ---------------------------------------------------------------- mounting
  const mountIf = (key: string, roots: string[], id: string, o: { movable?: boolean } = {}): UiaView | undefined => {
    const l = host.layout(key);
    if (!l) return undefined;
    try { return host.mount(l, roots, { id, visible: false, movable: o.movable }); } catch (e) { console.warn('[missions]', id, e); return undefined; }
  };
  const contactV = mountIf('missionContact', ['Msn_Base'], 'missionContact');
  const selectV = mountIf('missionSelect', ['Msn_Base'], 'missionSelect');
  const moreV = mountIf('missionMoreInfo', ['Msn_Base'], 'missionMoreInfo');
  const statusV = mountIf('missionStatus', ['Msn_Base'], 'missionStatus');
  const miniV = mountIf('miniObjectives', ['MiniObj_Frame'], 'missionObjectives');
  const talkV = mountIf('compass', ['Transient_Frame'], 'missionDialogue');
  // Its 800×600 rect (y 447–617) runs off the bottom and over the compass; it stands on the compass instead.
  if (talkV) {
    // Preserve the portrait and frame while allowing longer operator messages to wrap.
    const width = Math.max(240, Math.min(460, window.innerWidth - 36));
    talkV.resize('Transient_Frame', width, 170);
    talkV.el.style.marginLeft = (240 - width) / 2 + 'px';
    talkV.el.style.marginTop = '-122px';
  }
  const popupV = mountIf('popupMenu', ['Popup_Frame'], 'missionPopup', { movable: false });
  const boxV = mountIf('messageBox', ['MB_BG'], 'missionBox');
  const lootV = mountIf('container', ['Container_BG'], 'missionLoot');
  const eventV = mountIf('eventMessage', ['event_message'], 'missionEvent', { movable: false });
  const pages: Record<Page, string> = { contacts: 'missionContact', select: 'missionSelect', more: 'missionMoreInfo' };

  // ---------------------------------------------------------------- the window's state
  let open = false;
  let page: Page = 'contacts';
  let selContact: Contact | null = null;
  let listTxn: number | null = null;
  let selIndex: number | null = null;
  let tab: 'status' | 'objectives' | 'log' = 'objectives';
  let trackerWanted = true;
  let trackerShown = false;

  const portrait = (v: UiaView | undefined, name: string, rid: number) => {
    if (!v || !rid) return;
    const tex = host.art.get(rid);
    if (tex) { v.icon(name, tex.url); return; }
    void host.art.load(rid).then((t) => { if (t) v.icon(name, t.url); });
  };
  const contactName = (id: number, nameId: number) => S(nameId) ?? ms.contact(id)?.name ?? (id ? `Contact ${id}` : '');
  const rows = (v: UiaView | undefined, name: string, slider?: string) => {
    const el = v?.content(name, 'uia-list msn-rows');
    if (el && slider && !el.classList.contains('uia-noscrollbar')) v!.bindScroll(slider, el);
    return el;
  };
  const row = (label: string, sel: boolean, onclick: (() => void) | null, color = '#fff', extra?: string) => {
    const r = h('div', { class: 'msn-row' + (sel ? ' sel' : '') + (onclick ? '' : ' msn-head'), onclick: onclick ?? undefined });
    const t = host.txt(label, color); t.style.flex = '1';
    r.append(t);
    if (extra) r.append(host.txt(extra, col('Text_Disabled', '#999')));
    return r;
  };

  function show(which: Page | 'status' | null) {
    // Updating the tracker must not bring an already open mission window over the map.
    for (const [p, id] of Object.entries({ ...pages, status: 'missionStatus' })) {
      if (host.isVisible(id) !== (which === p)) host.setVisible(id, which === p);
    }
  }
  function toggle(want?: boolean) {
    open = want ?? !open;
    if (open) core.game.onMissionsOpen?.();
    if (open && !ms.active && page === 'contacts' && !ms.contacts.length && core.game.store) void ms.loadSponsors((p) => core.game.store!.readPath(p));
    render();
  }

  // ---------------------------------------------------------------- Contacts List (MissionContact.uia)
  contactV?.onClick('Msn_Button_Call', () => callSelected());
  contactV?.onClick('Msn_Button_Close', () => toggle(false));
  function callSelected() {
    const c = selContact ?? ms.contactList()[0];
    if (!c) return;
    selContact = c;
    if (c.org >= 1 && c.org <= 8) { listTxn = ms.call(c.org); selIndex = null; page = 'select'; }
    else {
      // No list request for a neighbourhood contact is known (no capture): their list comes from using them in the
      // street (80 c7 … 02). Show the list they gave last.
      const last = [...ms.lists.values()].reverse().find((l) => l.header.contact === c.id);
      if (last) { listTxn = last.txn; page = 'select'; }
      else core.state.sys(`Find ${c.name} in the street to hear what they have for you.`);
    }
    render();
  }
  function renderContacts() {
    if (!contactV) return;
    contactV.text('Msn_Label_OrgContacts', S(STR.contactsList) ?? 'Contacts List');
    const list = rows(contactV, 'Msn_Tree_Contacts', 'Msn_Slider_Contacts');
    if (!list) return;
    const item = host.layout('contactItem');
    list.replaceChildren();
    for (const c of ms.contactList()) list.append(contactRow(c, item));
    if (!ms.contactList().length) list.append(row(ms.contacts.length ? 'No contacts' : 'Reading the contacts…', false, null, col('Text_Disabled', '#999')));
    contactV.disabled('Msn_Button_Call', !ms.contactList().length);
  }
  function contactRow(c: Contact, item: UiaLayout | undefined): HTMLElement {
    const pick = () => { selContact = c; render(); };
    if (!item) return row(c.name, selContact?.id === c.id, pick, '#fff', ORGS[c.org]);
    const v = new UiaView(item, host.ctx, item.roots, 'contact-' + c.id);
    v.el.classList.add('uia-listitem');
    v.text('Label_Title', S(c.nameId) ?? c.name);
    v.text('Label_Org', ORGS[c.org] ?? '');
    v.text('Label_Local', c.org ? '' : 'Neighborhood');
    v.text('Label_Number', c.code ? c.code.toUpperCase() : '');
    v.show('Check_Flag', false); v.show('Button_Folder', false);
    portrait(v, 'Image_Portrait', c.portrait);
    if (selContact?.id === c.id) v.el.classList.add('sel');
    v.el.style.outline = selContact?.id === c.id ? '1px solid rgba(64,255,64,.7)' : '';
    v.el.addEventListener('click', pick);
    v.el.addEventListener('dblclick', () => { selContact = c; callSelected(); });
    return v.el;
  }

  // ---------------------------------------------------------------- MissionSelection.uia
  selectV?.onClick('Msn_Button_ChangeContact', () => { page = 'contacts'; render(); });
  selectV?.onClick('Msn_Button_Download', () => { if (ms.info && ms.info.index === selIndex) { page = 'more'; render(); } });
  selectV?.onClick('Msn_Button_Close', () => toggle(false));
  for (const n of ['Msn_Button_Difficulty_Up', 'Msn_Button_Difficulty_Down', 'Msn_Button_Size_Up', 'Msn_Button_Size_Down']) selectV?.disabled(n, true);
  const currentList = () => (listTxn !== null ? ms.lists.get(listTxn) : undefined) ?? undefined;
  function header(v: UiaView | undefined) {
    const l = currentList();
    const id = l?.header.contact ?? selContact?.id ?? 0, nameId = l?.header.nameId ?? selContact?.nameId ?? 0;
    v?.text('Msn_Label_ContactName', contactName(id, nameId));
    portrait(v, 'Msn_Image_ContactPortrait', l?.header.portrait ?? selContact?.portrait ?? 0);
  }
  function renderSelect() {
    if (!selectV) return;
    header(selectV);
    const l = currentList();
    const c = l ? ms.contact(l.header.contact) : selContact;
    selectV.text('Msn_Label_ContactText', !l || !l.done ? 'Mission download in progress...' : l.entries.length ? (c?.introTextId ? S(c.introTextId) ?? '' : '') : S(STR.noMissions) ?? 'No missions found');
    const tree = rows(selectV, 'Msn_Tree_Missions', 'Msn_Slider_Missions');
    if (tree) {
      tree.replaceChildren();
      const entries = l?.entries ?? [];
      for (const [plot, label] of [[true, STR.critical], [false, STR.standard]] as const) {
        const group = entries.filter((e) => e.plot === plot);
        if (!group.length) continue;
        tree.append(row(S(label) ?? (plot ? 'Critical Missions' : 'Standard Missions'), false, null, col('Status_Headers', '#9cf')));
        for (const e of group) tree.append(row('  ' + e.title, selIndex === e.index, () => { selIndex = e.index; ms.details(e.txn, e.index); render(); }));
      }
    }
    const info = ms.info && ms.info.index === selIndex ? ms.info : null;
    const title = l?.entries.find((e) => e.index === selIndex)?.title;
    selectV.textParams('Msn_Label_SelectedMission', title ?? '—');
    selectV.text('Msn_Label_Details', info ? info.description : selIndex !== null ? 'Mission download in progress...' : '');
    selectV.text('Msn_Text_Difficulty', info ? String(info.difficulty) : '');
    selectV.text('Msn_Text_Size', '');
    selectV.text('Msn_Button_Download', 'Review');
    selectV.disabled('Msn_Button_Download', !info);
  }

  // ---------------------------------------------------------------- MissionMoreInfo.uia
  let welcomePending = false;
  function acceptMission() {
    const welcome = ms.info?.title === 'Welcome to the Matrix';
    if (!ms.accept()) return false;
    welcomePending = welcome;
    page = 'contacts';
    // The full-size journal covers the street and hides touch controls.
    if (welcome) toggle(false);
    else render();
    return true;
  }
  moreV?.onClick('Msn_Button_Accept', acceptMission);
  moreV?.onClick('Msn_Button_Back', () => { page = 'select'; render(); });
  moreV?.onClick('Msn_Button_ChangeContact', () => { page = 'contacts'; render(); });
  moreV?.onClick('Msn_Button_Close', () => toggle(false));
  function renderMore() {
    if (!moreV) return;
    header(moreV);
    const i = ms.info;
    moreV.text('Msn_Label_ContactText', S(STR.confirm) ?? '');
    moreV.textParams('Msn_Label_SelectedMission', i?.title ?? '—');
    moreV.text('Msn_Label_Timeout', '');
    const list = rows(moreV, 'Msn_List_Preview', 'Msn_Slider_Missions');
    if (list) {
      list.replaceChildren();
      if (i) {
        list.append(host.line(S(STR.distanceFirst, Math.round(i.firstDistance / 100)) ?? `Distance to first location: ${Math.round(i.firstDistance / 100)} meters`));
        if (i.lastDistance && Math.abs(i.lastDistance - i.firstDistance) > 1) list.append(host.line((S(STR.totalDistance, Math.round(i.lastDistance / 100)) ?? '').replace(/^\r?\n/, '')));
      }
    }
    moreV.text('Msn_Label_Details', i?.title === 'Welcome to the Matrix'
      ? 'Follow the gold marker out of Uriah. Take the elevator to floor 7 and talk to Abalakin.'
      : i?.description ?? '');
    moreV.disabled('Msn_Button_Accept', !i);
  }

  // ---------------------------------------------------------------- MissionStatus.uia
  statusV?.onClick('MissionInfo_Option_Status', () => { tab = 'status'; render(); });
  statusV?.onClick('MissionInfo_Option_Objectives', () => { tab = 'objectives'; render(); });
  statusV?.onClick('MissionInfo_Option_Log', () => { tab = 'log'; render(); });
  statusV?.onClick('MissionInfo_Button_Abort', () => ask(S(STR.abort) ?? 'Abort', S(STR.abortSure) ?? 'Are you certain you wish to abort your current mission?', [['Yes', () => ms.abort()], ['No', () => {}]]));
  statusV?.onClick('MissionInfo_Check_ObjMini', () => { trackerWanted = !trackerWanted; render(); });
  statusV?.onClick('CUICheck-3', () => toggle(false));
  statusV?.onClick('Msn_Button_Close', () => toggle(false));
  statusV?.onClick('Msn_Button_ChangeContact', () => {});
  statusV?.disabled('Msn_Button_ChangeContact', true);
  for (const n of ['MissionInfo_List_Status', 'MissionInfo_List_Log', 'MissionInfo_List_Objectives']) statusV?.show(n, false);
  function objectiveLines(target: HTMLElement, list: ObjectiveRow[], withDone: boolean) {
    const f = core.game.position();
    for (const o of list) {
      if (!withDone && o.state === M.OBJECTIVE.done) continue;
      const done = o.state === M.OBJECTIVE.done;
      const r = h('div', { class: 'msn-obj' + (done ? ' msn-done' : '') });
      r.append(host.txt(done ? '✓' : '•', done ? col('Text_Equipped', '#7f7') : '#ffe070'));
      const npc = !done ? ms.npcFor(o) : undefined;
      const objective = npc?.hostile && /^kill the simulacrum\.?$/i.test(o.text)
        ? 'Defeat ' + npc.name + ' (simulacrum)' : o.text;
      const t = host.line(objective, '', { color: done ? col('Text_Disabled', '#999') : col('Text_Normal', '#fff') }); t.style.flex = '1';
      r.append(t);
      const pos = npc?.pos ?? ms.active?.waypoints.get(0)?.pos;
      if (!done && pos && f && !ms.world?.guide?.()) {
        const direction = objectiveDirection(pos[0] - f[0], pos[2] - f[2]);
        const vertical = pos[1] - f[1];
        const floor = Math.abs(vertical) >= 300 && metres(pos, f) < 50 ? (vertical > 0 ? ' up' : ' down') : '';
        r.append(host.txt(`${Math.round(metres(pos, f))} m ${direction}${floor}`.trim(), '#ffe070', 1));
      }
      target.append(r);
    }
  }
  function renderStatus() {
    const a = ms.active;
    if (!statusV || !a) return;
    statusV.text('Msn_Label_ContactName', contactName(a.contact, a.nameId));
    portrait(statusV, 'Msn_Image_ContactPortrait', a.portrait);
    statusV.textParams('Msn_Label_SelectedMission', a.title);
    for (const [n, t] of [['MissionInfo_Option_Status', 'status'], ['MissionInfo_Option_Objectives', 'objectives'], ['MissionInfo_Option_Log', 'log']] as const) statusV.checked(n, tab === t);
    statusV.checked('MissionInfo_Check_ObjMini', trackerWanted);
    const list = statusV.content('Msn_Frame_Tabs', 'uia-list uia-tabpage')!;
    list.replaceChildren();
    if (tab === 'objectives') {
      const cur = [...a.objectives.values()].filter((o) => o.phase === ms.phase);
      const guide = ms.world?.guide?.();
      if (guide) list.append(host.line(routeText(guide), '', { color: '#ffe070' }));
      objectiveLines(list, cur, true);
      if (!cur.length) list.append(host.line(a.briefings.length ? '' : 'Mission download in progress...'));
    } else if (tab === 'status') {
      const b = a.briefings.at(-1);
      if (b) list.append(host.line(b.text));
      const f = core.game.position();
      for (const [i, w] of a.waypoints) list.append(host.line(`{c:FFFF00}${i + 1}.{/c} ${S(STR.distance, Math.round(metres(w.pos, f))) ?? Math.round(metres(w.pos, f)) + ' meters'}`));
    } else {
      for (const e of ms.log.slice(-60)) list.append(host.line(e.text, '', { color: e.kind === 'done' ? col('Text_Equipped', '#7f7') : e.kind === 'dialogue' ? col('Text_Chat_Tell', '#c9f') : col('Text_Normal', '#fff') }));
      list.scrollTop = list.scrollHeight;
    }
  }

  // ---------------------------------------------------------------- MiniObjectives.uia (the tracker)
  function routeText(guide: import('../../game/mission-guide').MissionStep) {
    const f = core.game.position(), [x, , z] = guide.pos;
    const label = guide.via ? guide.via + ' · ' + guide.label : guide.label;
    if (!f) return label;
    const factor = guide.via === 'Turn' ? 10 : 1;
    const bearing = objectiveDirection((x - f[0]) * factor, (z - f[2]) * factor);
    const range = Math.max(guide.via === 'Turn' ? 1 : 0, Math.round(Math.hypot(x - f[0], z - f[2]) / 100));
    return range ? `${label} · ${range} m ${bearing}`.trim() : label;
  }
  miniV?.onClick('MiniObj_Button_Close', () => { trackerWanted = false; render(); });
  function renderTracker() {
    if (!miniV) return;
    const want = (!!ms.active || !!ms.world?.guide?.()) && trackerWanted;
    if (want !== trackerShown) { host.setVisible('missionObjectives', want); trackerShown = want; }
    if (!want) return;
    miniV.text('MiniObj_Title', ms.active ? S(STR.objectives) ?? 'Objectives' : 'Return to street');
    const list = rows(miniV, 'MiniObj_List', 'MiniObj_Slider');
    if (!list) return;
    list.replaceChildren();
    const open = trackedObjectives(ms);
    const guide = ms.world?.guide?.(), f = core.game.position();
    if (ms.world?.inFight?.()) {
      list.append(host.line('Choose a tactic below. Combat continues each round.', '', { color: '#ffe070' }));
    } else if (guide && f) {
      list.append(host.line(routeText(guide), '', { color: '#ffe070' }));
    } else if (!open.length && ms.active?.briefings.length) {
      const last = ms.dialogue.at(-1);
      list.append(host.line(last?.clientString ? S(last.textId) ?? '' : ms.active.objectives.size ? S(STR.leaveNow) ?? '' : '', '', { color: '#ffe070' }));
    }
    objectiveLines(list, open, false);
  }

  // ---------------------------------------------------------------- dialogue (Compass.uia Transient_Frame)
  const queue: { portrait: number; speaker: string; text: string }[] = [];
  let shownUntil = 0;
  let showing = false;
  talkV?.onClick('Transient_Frame', () => { shownUntil = 0; nextLine(); });
  function speakerOf(d: M.Dialogue) {
    if (d.speaker) return d.speaker;
    if (d.nameId) return S(d.nameId) ?? '';
    return ms.active ? contactName(ms.active.contact, ms.active.nameId) : '';
  }
  function enqueue(d: M.Dialogue) {
    const text = d.clientString ? S(d.textId) : d.text;
    if (!text) return;
    queue.push({ portrait: d.portrait, speaker: speakerOf(d), text });
    if (!showing) nextLine();
    else talkV?.show('Transient_Frame_Stack', true);
  }
  function say(speaker: string, text: string, portraitRid = 0) { queue.push({ portrait: portraitRid, speaker, text }); if (!showing) nextLine(); }
  function nextLine() {
    const l = queue.shift();
    if (!talkV) return;
    if (!l) { showing = false; host.setVisible('missionDialogue', false); return; }
    showing = true;
    talkV.text('Transient_Caption', l.speaker, col('Text_TitleBar', '#9cf'));
    // The template's bitmap label clips after four lines, leaving the lower part of the frame empty.
    const body = talkV.content('Transient_Frame', 'msn-dialogue');
    if (body) {
      body.style.inset = '40px 10px 10px';
      body.replaceChildren(...richText(l.text));
      body.scrollTop = 0;
    }
    talkV.icon('Transient_Portrait', undefined);
    portrait(talkV, 'Transient_Portrait', l.portrait);
    talkV.show('Transient_Frame_Stack', queue.length > 0);
    host.setVisible('missionDialogue', true);
    host.front('missionDialogue');
    shownUntil = performance.now() + lineSeconds(l.text) * 1000;
  }

  // ---------------------------------------------------------------- PopupMenu.uia: a mission NPC's or object's uses
  let popupFor: MissionNpc | null = null;
  function openMenu(npc: MissionNpc) {
    if (!popupV) { ms.use(npc.view, npc.spawn, M.USE[defaultUse(npc)]); return; }
    popupFor = npc;
    const list = popupV.content('Popup_List', 'uia-list msn-rows')!;
    list.replaceChildren();
    const uses: M.UseName[] = npc.usable ? ['open', 'hack', 'take'] : ms.actionsFor(npc);
    for (const u of uses) list.append(row(S(USE_LABEL[u]) ?? u, false, () => { closeMenu(); interact(npc, u); }));
    list.append(row('Cancel', false, () => closeMenu(), col('Text_Disabled', '#999')));
    host.setVisible('missionPopup', true);
    host.front('missionPopup');
  }
  const closeMenu = () => { popupFor = null; host.setVisible('missionPopup', false); };
  function defaultUse(n: MissionNpc): M.UseName {
    if (n.usable) return 'open';
    // The open goal decides: Get / Give when one names this NPC, else Talk (retail's double-click default).
    const goal = ms.openObjectives().find((o) => ms.npcFor(o)?.view === n.view);
    if (goal && /^get\b/i.test(goal.text) && n.giver) return 'get';
    if (goal && /^give\b/i.test(goal.text)) return 'give';
    return 'talk';
  }
  function interact(n: MissionNpc, u: M.UseName = defaultUse(n)) {
    const f = core.game.position();
    // The client checks reach itself ("Target is out of range."); ours: 6 m for NPCs, 3 m for objects.
    const d = metres(n.pos, f);
    if ((Number.isFinite(d) && d > (n.usable ? 3 : 6)) || (n.pos && f && ms.world?.canReach?.(f, n.pos) === false)) {
      core.state.sys(S(STR.outOfRange) ?? 'Target is out of range.'); core.state.changed(); return false;
    }
    ms.use(n.view, n.spawn, M.USE[u]);
    return true;
  }
  // The target window: clicking the name of a targeted mission NPC opens its menu.
  const targetV = host.view('target');
  targetV?.onClick('Target_Label_Name', () => { const t = core.state.target; const n = t != null ? ms.npcs.get(t) : undefined; if (n) openMenu(n); });

  // ---------------------------------------------------------------- MessageBox.uia: summary, abort question, prompts
  const boxBtns = h('div', { class: 'msn-boxbtns' });
  boxV?.node('MB_BG')?.el.append(boxBtns);
  for (const n of ['MB_Button_Yes', 'MB_Button_No', 'MB_Button_OK', 'MB_TimeoutText']) boxV?.show(n, false);
  function ask(title: string, text: string, buttons: [string, () => void][]) {
    if (!boxV) { buttons[0]?.[1](); return; }
    boxV.text('MB_Title', title, col('Text_TitleBar', '#9cf'));
    boxV.text('MB_Text', text);
    boxBtns.replaceChildren(...buttons.map(([label, f]) => host.button(label, () => { host.setVisible('missionBox', false); f(); }, 64, 25)));
    host.setVisible('missionBox', true);
    host.front('missionBox');
  }

  // ---------------------------------------------------------------- Chat_Text.uia: Skip Tutorial (../../net/mission.ts SKIP_TUTORIAL)
  // Hidden by the chat view's setup; any 81 02 outside views 0x1d..0x22 shows it until the next world load.
  const chatV = host.view('chat');
  const syncSkip = () => chatV?.show('Chat_Text_Button_Skip', ms.tutorialSkip);
  chatV?.onClick('Chat_Text_Button_Skip', () => ask(S(M.SKIP_TUTORIAL.title) ?? 'Leave the Tutorial?', S(M.SKIP_TUTORIAL.text) ?? 'Do you wish to leave the tutorial and jack into the Matrix?',
    [[S(0x02000007) ?? 'Yes', () => ms.skipTutorial()], [S(0x02000000) ?? 'No', () => {}]]));
  syncSkip();

  // ---------------------------------------------------------------- Container.uia: loot (81 19)
  lootV?.onClick('Container_Button_TakeAll', () => { ms.takeAll(); host.setVisible('missionLoot', false); });
  lootV?.onClick('Container_Button_Close', () => host.setVisible('missionLoot', false));
  function showLoot(l: M.Loot) {
    // [items] One Container window: when the items module's loot window is mounted (src/ui/items/loot.ts), it shows
    // every 81 19 (corpses and mission containers, with Take All / Close); this one only without it.
    if (!lootV || host.view('loot')) return;
    lootV.text('Container_Title', S(l.titleId) ?? S(STR.loot) ?? 'Loot', col('Text_TitleBar', '#9cf'));
    const list = rows(lootV, 'Container_List', 'Container_Slider')!;
    list.replaceChildren();
    for (const it of l.items) {
      const n = core.named('item', it.goid);
      const r = row(n.name, false, null);
      if (n.icon) { const ic = h('i', { class: 'uia-icon' }); ic.style.backgroundImage = `url("${n.icon}")`; r.prepend(ic); }
      list.append(r);
    }
    host.setVisible('missionLoot', true);
    host.front('missionLoot');
  }

  // ---------------------------------------------------------------- EventMessage.uia: level up
  eventV?.onClick('event_message', () => { host.setVisible('missionEvent', false); host.toggle('character', true); });
  function levelUp(level: number) {
    say(S(0x2800007f) ?? 'Level Up', `${S(STR.levelUp) ?? 'You gain a level.'}\n${level}`);
    if (eventV) { host.setVisible('missionEvent', true); eventV.node('event_message')?.el.classList.add('msn-blink'); eventV.node('event_message')!.el.title = `Level ${level}`; }
  }

  // ---------------------------------------------------------------- world markers (waypoints, mission NPCs)
  const markers = new Map<string, HTMLElement>();
  // docs/PERF.md "HUD round 4": drawn into one canvas (marker-canvas.ts); `?msnmarkers=dom` keeps the DOM markers
  const markerCanvas = new MarkerCanvas((text, color, k) => (host.txt(text, color, 1).querySelector('canvas') as HTMLCanvasElement | null) ?? systemLabel(text, color, k));
  const markerDraws: MarkerDraw[] = [];
  function renderMarkers() {
    const w = ms.world;
    const a = ms.active;
    // docs/PERF.md "HUD round 3": every frame, so nothing is allocated while there's no mission and no marker
    if (!markers.size && !markerDraws.length && !(a && w) && !extraWaypoints.size) return;
    const want = new Map<string, { pos: V3; label: string; npc: boolean }>();
    const f = core.game.position();
    // [parity] #26 waypoints outside a mission (/hardline's, ../parity/hardline-waypoint.ts); reaching one removes it
    for (const [k, wp] of extraWaypoints) {
      const m = metres(wp.pos, f);
      if (m < EXTRA_WAYPOINT_REACHED_M) { extraWaypoints.delete(k); continue; }
      if (w) want.set('x' + k, { pos: wp.pos, label: S(STR.meters, Math.round(m)) ?? '', npc: false });
    }
    const guide = w?.guide?.();
    if (guide && f) {
      const metresAway = Math.round(metres(guide.pos, f));
      const npc = !!guide.npc && !guide.via;
      if (!w?.inFight?.() && (!npc || metresAway > 3)) {
        want.set(npc ? 'contact' : 'route', { pos: guide.pos, label: (guide.via ?? guide.label) + (metresAway ? ' · ' + metresAway + ' m' : ''), npc });
      }
    } else if (a && w && !w.guide) {
      for (const [i, wp] of a.waypoints) want.set('w' + i, { pos: wp.pos, label: S(STR.meters, Math.round(metres(wp.pos, f))) ?? '', npc: false });
      for (const o of ms.openObjectives()) { const n = ms.npcFor(o); if (n?.pos) want.set('n' + n.view, { pos: n.pos, label: `${n.name} ${Math.round(metres(n.pos, f))} m`, npc: true }); }
    }
    const vp = w?.viewProj(), size = w?.size();
    const position = (key: string, m: { pos: V3; label: string; npc: boolean }) => {
      if (!vp || !size) return null;
      const point: V3 = [m.pos[0], m.pos[1] + (m.npc ? 120 : 60), m.pos[2]];
      if (key !== 'route' && key !== 'contact') return project(vp, point, size.w, size.h);
      const marker = routeMarker(vp, point, size.w, size.h, uiScale());
      if (marker.hint) m.label = marker.hint;
      return marker.pos;
    };
    if (!markerCanvas.domMode) {
      for (const el of markers.values()) el.remove();
      markers.clear();
      markerDraws.length = 0;
      if (vp && size) for (const [k, m] of want) {
        const p = position(k, m);
        if (p) markerDraws.push({ key: k, x: p[0], y: p[1], label: m.label, npc: m.npc });
      }
      markerCanvas.show(markerDraws, size?.w ?? innerWidth, size?.h ?? innerHeight, uiScale());
      return;
    }
    markerCanvas.clear();
    markerDraws.length = 0;
    for (const [k, el] of markers) if (!want.has(k)) { el.remove(); markers.delete(k); }
    if (!w) return;
    for (const [k, m] of want) {
      let el = markers.get(k);
      if (!el) { el = h('div', { class: 'msn-marker' + (m.npc ? ' off' : '') }, h('i', {}), h('span', {})); document.body.append(el); markers.set(k, el); }
      const p = position(k, m);
      el.style.display = p ? '' : 'none';
      if (!p) continue;
      const s = Number(getComputedStyle(document.documentElement).getPropertyValue('--mxo-ui-scale')) || 1;
      el.style.left = p[0] / s + 'px'; el.style.top = p[1] / s + 'px';
      const span = el.lastElementChild as HTMLElement;
      if (span.dataset.t !== m.label) { span.dataset.t = m.label; span.replaceChildren(host.txt(m.label, m.npc ? '#8cf' : '#ffe070', 1)); }
    }
  }

  // ---------------------------------------------------------------- events
  const onEvent = (e: MissionEvent) => {
    if (e.t === 'dialogue') enqueue(e.line);
    else if (e.t === 'accept') { trackerWanted = true; tab = 'objectives'; selIndex = null; }
    else if (e.t === 'briefing' && welcomePending) {
      welcomePending = false;
      if (ms.active?.title === 'Welcome to the Matrix') say(contactName(ms.active.contact, ms.active.nameId), e.briefing.text, ms.active.portrait);
    }
    else if (e.t === 'end') summary(e.result);
    else if (e.t === 'levelUp') levelUp(e.level.level);
    else if (e.t === 'loot') showLoot(e.loot);
    else if (e.t === 'tutorialSkip') syncSkip();
    else if (e.t === 'modal') ask('', S(e.modal.stringId) ?? e.modal.text, [[S(e.modal.left) ?? 'Yes', () => ms.answer(e.modal.message, true)], [S(e.modal.right) ?? 'No', () => ms.answer(e.modal.message, false)]]);
    // The page switches now (status on accept, the list at the end): the HUD's own re-render waits for an animation
    // frame, which a background tab never gets.
    if (e.t === 'accept' || e.t === 'end') render();
    core.state.changed();
  };
  cleanups.push(ms.on(onEvent));
  function summary(r: { status: number; exp: number; info: number; title: string; seconds: number; levels: number[] }) {
    const ok = r.status === M.END_STATUS.complete;
    const title = ok ? S(STR.completed) ?? 'Mission Completed!' : r.status === M.END_STATUS.aborted ? S(STR.abort) ?? 'Abort' : S(STR.failed) ?? 'Mission Failed!';
    const pay = ok ? (S(STR.payment, r.info.toLocaleString() + ' info', r.exp.toLocaleString()) ?? `Payment: ${r.info} info, +${r.exp} XP`).replace('$i ', '') : '';
    ask(title, `{c:00FF00}${r.title}{/c}\r\n${pay}${ok ? '\r\n' + (S(STR.leaveNow) ?? '') : ''}`, [['OK', () => {}]]);
  }

  // ---------------------------------------------------------------- render
  function render() {
    if (!open) show(null);
    else if (ms.active) show('status');
    else show(page);
    if (open) {
      if (ms.active) renderStatus();
      else if (page === 'contacts') renderContacts();
      else if (page === 'select') renderSelect();
      else renderMore();
    }
    renderTracker();
    if (!ms.active && popupFor) closeMenu();
  }
  const tick = () => {
    if (showing && performance.now() > shownUntil) nextLine();
    renderMarkers();
    renderTracker();
    if (open && ms.active && tab !== 'log') renderStatus();
  };
  const rafTick = () => { renderMarkers(); raf = requestAnimationFrame(rafTick); };
  let raf = requestAnimationFrame(rafTick);

  // For e2e and other modules: the window's controls.
  const api = {
    /** The mission state (checks and the perf harness's synthetic markers) and the markers' canvas (A/B switch). */
    state: ms, markers: markerCanvas,
    /**
     * [QA / perf] `n` synthetic waypoints 15 m apart in front of the player (n = 0 removes them), so the world markers
     * show without a mission: mxoMissions.seedMarkers() in the console.
     */
    seedMarkers(n = 4) {
      const f = core.game.position(), yaw = core.game.yaw();
      if (!f || (!n && !ms.active)) return 0;
      const m = (ms as unknown as { ensureActive(at: number): { waypoints: Map<number, unknown> } }).ensureActive(performance.now());
      for (const i of [...m.waypoints.keys()]) if (i >= 100) m.waypoints.delete(i);
      for (let i = 0; i < n; i++) {
        const ang = yaw + (i - (n - 1) / 2) * 0.25, d = 1500 + i * 500;
        m.waypoints.set(100 + i, { index: 100 + i, pos: [f[0] + Math.sin(ang) * d, f[1] - 160, f[2] + Math.cos(ang) * d], door: 0, at: 0 });
      }
      return n;
    },
    open: () => toggle(true), close: () => toggle(false), page: () => (ms.active ? 'status' : page),
    pickContact(id: number) { selContact = ms.contactList().find((c) => c.id === id) ?? null; render(); return !!selContact; },
    call: () => callSelected(),
    pickMission(title: string) { const l = currentList(); const e = l?.entries.find((x) => x.title === title); if (!e) return false; selIndex = e.index; ms.details(e.txn, e.index); render(); return true; },
    preview: () => { if (ms.info && ms.info.index === selIndex) { page = 'more'; render(); return true; } return false; },
    accept: acceptMission,
    interact, openMenu, defaultUse,
    dialogue: () => ({ showing, queued: queue.length, caption: talkV?.node('Transient_Caption')?.el.textContent ?? '', text: talkV?.el.querySelector('.msn-dialogue')?.textContent ?? '' }),
    visible: (id: string) => host.isVisible(id),
    closeBox: () => host.setVisible('missionBox', false),
  };
  (window as any).mxoMissions = api;
  ms.ui = api;

  return {
    windows: { missions: { ids: ['missionContact', 'missionSelect', 'missionMoreInfo', 'missionStatus'], render, toggle } },
    render, tick,
    close() { for (const f of cleanups) f(); cancelAnimationFrame(raf); for (const el of markers.values()) el.remove(); markers.clear(); markerCanvas.clear(); if (ms.ui === api) ms.ui = null; },
  };
}

/** World → CSS pixels with the renderer's view-projection (reversed-Z, clip w = view depth), or null when behind. */
export function project(vp: Float32Array, p: V3, w: number, hgt: number): [number, number] | null {
  const x = vp[0] * p[0] + vp[4] * p[1] + vp[8] * p[2] + vp[12];
  const y = vp[1] * p[0] + vp[5] * p[1] + vp[9] * p[2] + vp[13];
  const cw = vp[3] * p[0] + vp[7] * p[1] + vp[11] * p[2] + vp[15];
  if (cw <= 1) return null;
  const sx = (x / cw * 0.5 + 0.5) * w, sy = (1 - (y / cw * 0.5 + 0.5)) * hgt;
  if (sx < -50 || sy < -50 || sx > w + 50 || sy > hgt + 50) return null;
  return [sx, sy];
}

/** Keep the next turn visible when the player faces away or looks down at the road. */
export function routeMarker(vp: Float32Array, p: V3, width: number, height: number, scale: number) {
  const inset = Math.min(width / 4, 86 * scale);
  const x = vp[0] * p[0] + vp[4] * p[1] + vp[8] * p[2] + vp[12];
  const depth = vp[3] * p[0] + vp[7] * p[1] + vp[11] * p[2] + vp[15];
  const pos: [number, number] = [width / 2, height * .46];
  let hint = '';
  if (depth <= 1 && Math.abs(x) < Math.abs(depth) * .2) {
    hint = 'Turn around';
  } else if (depth <= 1 || Math.abs(x) > depth) {
    pos[0] = x < 0 ? inset : width - inset;
    hint = x < 0 ? 'Turn left' : 'Turn right';
  } else {
    pos[0] = Math.max(inset, Math.min(width - inset, (.5 + .5 * x / depth) * width));
    const y = vp[1] * p[0] + vp[5] * p[1] + vp[9] * p[2] + vp[13];
    pos[1] = Math.max(height * .23, Math.min(height * .73, (.5 - .5 * y / depth) * height));
  }
  return { pos, hint };
}

registerUiaModule({ id: 'missions', layouts: LAYOUTS, build });
