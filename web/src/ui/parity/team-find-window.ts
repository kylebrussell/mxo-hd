/**
 * Find Team Members in the stock layouts, over ./team-find.ts (docs/PARITY-GAPS.md #11):
 *   MissionTeamFind.uia (MissionTeamFind_Base)       the results (MissionTeamFind_Results), Invite, Advanced Find, Close
 *   MissionTeamFindListItem.uia (BG)                 one result row: Label_Name, Label_Level, Label_Discipline
 *   MissionTeamAdvancedFind.uia (bg)                 Min / Max level, Best Discipline, Organization, My Faction Only, Find
 * The team window (MissionTeamManagement.uia, src/ui/s8social/group-windows.ts) opens it with Find and flips Seek.
 */
import { parseUia, type UiaLayout } from '../../formats/uia';
import { layoutTextures, renderUia, type UiaView } from '../uia/render';
import { Win, colorOf, listIn, row, type WinHost } from '../s8social/win';
import { confirmBox } from '../s8social/dialogs';
import { ANY_DISCIPLINE, ORG_CHOICES, TF_STR, advancedSearch, type TeamFindModel } from './team-find';

export const TEAM_FIND_LAYOUTS = {
  find: { rid: 0xb200003a, root: 'MissionTeamFind_Base' },
  item: { rid: 0x020000c4, root: 'BG' },
  advanced: { rid: 0xb200003b, root: 'bg' },
} as const;
type Key = keyof typeof TEAM_FIND_LAYOUTS;

export interface TeamFindWindowDeps {
  /** A team invite by handle (80 8c), as the team window's Invite sends it. */
  invite(handle: string): void;
  /** A discipline's name (the row's best discipline is an ability id). */
  discipline(id: number): string;
}

export class TeamFindWindows {
  find: Win | null = null;
  advanced: Win | null = null;
  private item: UiaLayout | null = null;
  private layouts = new Map<Key, Promise<UiaLayout | null>>();
  constructor(private host: WinHost, readonly m: TeamFindModel, private d: TeamFindWindowDeps) {}

  private layout(k: Key) {
    let p = this.layouts.get(k);
    if (!p) {
      const def = TEAM_FIND_LAYOUTS[k];
      p = (async () => {
        const s = this.host.store;
        if (!s?.has(def.rid)) return null;
        const l = parseUia(await s.read(def.rid));
        return l.roots.some((r) => r.name === def.root) ? l : null;
      })().catch(() => null);
      this.layouts.set(k, p);
    }
    return p;
  }
  private str(id: number) { return this.host.hud.data.str(id) ?? ''; }
  get isOpen() { return !!this.find?.isOpen; }

  /** The team window's Find ('MTFd'): toggles the window; opening it searches at once. */
  async toggle(open = !this.isOpen) {
    if (!open) { this.close(); return; }
    const l = await this.layout('find');
    if (!l) { this.host.hud.state.sys('The Find Team Members layout is not available in this install.'); this.host.hud.state.changed(); return; }
    this.item ??= await this.layout('item');
    if (!this.find) {
      const w = (this.find = new Win(this.host, 'team-find', l, [TEAM_FIND_LAYOUTS.find.root]));
      for (const n of ['Close', 'MissionTeamFind_Close']) w.view.onClick(n, () => this.close());
      w.view.onClick('Invite', () => this.inviteSelected());
      w.view.onClick('Advanced_Find', () => void this.toggleAdvanced());
    }
    this.find.show(true);
    this.m.find();
  }
  /** Close ('MTFc'): the Find window and its Advanced Find (windows 0x18 and 0x19). */
  close() { this.find?.show(false); this.advanced?.show(false); }

  inviteSelected() {
    const s = this.m.selectedSeeker();
    if (!s) return false;
    this.d.invite(s.handle);
    return true;
  }

  async toggleAdvanced(open = !this.advanced?.isOpen) {
    if (!open) { this.advanced?.show(false); return; }
    const l = await this.layout('advanced');
    if (!l) return;
    if (!this.advanced) {
      const w = (this.advanced = new Win(this.host, 'team-find-advanced', l, [TEAM_FIND_LAYOUTS.advanced.root]));
      for (const n of ['button1', 'MissionTeamFind_Close']) w.view.onClick(n, () => w.show(false));
      w.view.onClick('button2', () => void this.advancedFind());
      w.view.onClick('MissionAdvancedFind_Faction', () => { const c = w.view.node('MissionAdvancedFind_Faction')!.el; w.view.checked('MissionAdvancedFind_Faction', !c.classList.contains('on')); });
      w.view.show('Discipline_Slider', false); // the dropdown's own list scroller, drawn by the <select> here
      const s = this.m.search;
      const min = w.view.node('MissionAdvancedFind_MinLevel')?.input, max = w.view.node('MissionAdvancedFind_MaxLevel')?.input;
      if (min) { min.value = String(s?.min ?? 1); min.inputMode = 'numeric'; }
      if (max) { max.value = String(s?.max ?? 50); max.inputMode = 'numeric'; }
      this.select(w.view, 'MissionAdvancedFind_BestDiscipline', [[ANY_DISCIPLINE, this.str(TF_STR.any) || 'Any']]);
      this.select(w.view, 'MissionAdvancedFind_Organization', ORG_CHOICES.map((c) => [c.org, this.str(c.str) || String(c.org)]));
    }
    this.advanced.show(true);
  }
  /** A DropDownList as a <select> over the widget (its own art stays around it). */
  private select(v: UiaView, name: string, options: [number, string][]) {
    const c = v.content(name, 'tf-select');
    if (!c) return;
    const s = document.createElement('select');
    s.className = 'tf-dropdown';
    for (const [value, label] of options) { const o = document.createElement('option'); o.value = String(value); o.textContent = label; s.append(o); }
    s.addEventListener('keydown', (e) => e.stopPropagation());
    c.replaceChildren(s);
  }
  private value(name: string, fallback: number) {
    const s = this.advanced?.view.node(name)?.el.querySelector('select');
    return s ? Number(s.value) : fallback;
  }

  /** Advanced Find's Find ('MTAP'): the level check, then the search in the Find window. */
  async advancedFind() {
    const v = this.advanced?.view;
    if (!v) return false;
    const s = advancedSearch(v.node('MissionAdvancedFind_MinLevel')?.input?.value ?? '', v.node('MissionAdvancedFind_MaxLevel')?.input?.value ?? '',
      !!v.node('MissionAdvancedFind_Faction')?.el.classList.contains('on'), this.value('MissionAdvancedFind_BestDiscipline', ANY_DISCIPLINE), this.value('MissionAdvancedFind_Organization', 8));
    if (!s) { void confirmBox(this.host, this.str(TF_STR.error) || 'ERROR!', this.str(TF_STR.badLevels), true); return false; }
    this.advanced!.show(false);
    if (!this.find?.isOpen) { await this.toggle(true); }
    this.m.find(s);
    return true;
  }

  render() {
    const w = this.find;
    if (!w?.isOpen) return;
    const hud = this.host.hud, m = this.m;
    const list = listIn(w, 'MissionTeamFind_Results', 'MissionTeamFind_ResultsSlider');
    if (m.pending || !m.results?.length) {
      const text = m.pending ? this.str(TF_STR.waiting) : this.str(TF_STR.none);
      const r = row(hud, text, { color: colorOf(hud, m.pending ? 'Text_Highlighted' : 'Text_Normal', '#fff') });
      r.dataset.status = m.pending ? 'waiting' : 'none';
      list.replaceChildren(r);
    } else list.replaceChildren(...m.results.map((s) => this.itemRow(s.charId, s.handle, s.level, this.d.discipline(s.discipline), m.selected === s.charId)));
    w.view.disabled('Invite', !m.selectedSeeker());
  }
  /** One MissionTeamFindListItem.uia row (or a plain row without the layout). */
  private itemRow(charId: number, handle: string, level: number, discipline: string, selected: boolean): HTMLElement {
    const hud = this.host.hud;
    let el: HTMLElement;
    if (this.item) {
      const v = renderUia(this.item, this.host.ctx(), 'team-find-row', [TEAM_FIND_LAYOUTS.item.root]);
      void this.host.ctx().art.preload(layoutTextures(this.item));
      v.text('Label_Name', handle);
      v.text('Label_Level', String(level));
      v.text('Label_Discipline', discipline);
      v.show('Image_Faction', false);
      el = v.el;
      el.classList.add('tf-row');
      el.style.position = 'relative';
    } else el = row(hud, `${handle}  ${level}  ${discipline}`);
    el.classList.toggle('sel', selected);
    el.dataset.charId = String(charId);
    el.dataset.handle = handle;
    el.title = `${handle} (${level})`;
    el.addEventListener('click', () => this.m.select(charId));
    el.addEventListener('dblclick', () => { this.m.select(charId); this.inviteSelected(); });
    return el;
  }

  reset() { this.find?.show(false); this.advanced?.show(false); this.find = this.advanced = null; }
}

export const TEAM_FIND_CSS = `
.tf-row { pointer-events: auto; cursor: pointer; }
.tf-row.sel { outline: 1px solid rgba(64, 255, 64, .8); background: rgba(64, 255, 64, .18); }
.tf-select { overflow: visible !important; }
.tf-dropdown { width: 100%; height: 100%; background: rgba(0, 0, 0, .6); color: #cfe; border: 0; font: 11px ui-sans-serif, system-ui, sans-serif; pointer-events: auto; }
`;
