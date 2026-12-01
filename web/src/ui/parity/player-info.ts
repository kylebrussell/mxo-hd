/**
 * Player Info and backgrounds in the stock layouts (../../net/player-info.ts has the records).
 *  - /details [handle] (or your player target): 81 92 → 81 93 + 81 98 into InfoPanel_Player.uia: full name, handle,
 *    level and health (from the view, when the player is in sight), trait (the TraitID's ability name), CQ points,
 *    organization, faction, crew and the background.
 *  - /setbackground: EditBackground.uia, filled from 81 94 → 81 95; Apply saves (81 96, long ones through 81 ab/ac),
 *    81 97 says "Background updated successfully." or "Background update failed."; Clear empties it; Cancel closes.
 *  - /getbackground: your background in chat ("Background\n----------------" and the text).
 * The client's strings: c60027ba … c60027c5. A player the server doesn't know (81 93 status 0x0c0001f6) has no
 * stock line in stringtable_client; the line here is ours.
 */
import type { UiaLayout } from '../../formats/uia';
import * as I from '../../net/player-info';
import { Win, type WinHost } from '../s8social/win';

export const INFO_LAYOUTS = {
  info: { rid: 0xb2001651, root: 'CUIWindow-frame' },
  editor: { rid: 0xc6000233, root: 'EDITBG_Window-frame' },
} as const;
export const INFO_STRINGS = {
  header: [0xc60027bc, 'Background\n----------------'], saved: [0xc60027bd, 'Background updated successfully.'],
  failed: [0xc60027be, 'Background update failed.'], editor: [0xc60027bf, 'Background Editor'],
  retrieving: [0xc60027c3, 'Retrieving background information...'],
} as const;
/** Organizations by the 81 93 Alignment byte (as the crew and faction windows name them). */
export const ORGS: Record<number, string> = { 0: 'None', 1: 'Zion', 2: 'Machines', 3: 'Merovingian', 4: 'EPN', 5: 'Cypherites' };

export interface PlayerInfoDeps {
  send(b: Uint8Array, note: string): void;
  sys(text: string): void;
  str(id: number): string | undefined;
  changed?(): void;
}

export class PlayerInfoModel {
  /** The last details asked for (81 93), with its public background (81 98) once it comes. */
  details: I.PlayerDetails | null = null;
  background: string | null = null;
  asked: string | null = null;
  /** Your own background (81 95) for the editor, and what /getbackground wants it for. */
  own: string | null = null;
  private ownFor: 'editor' | 'chat' | null = null;
  saving = false;
  log: { at: number; what: string }[] = [];
  onSaved?: (ok: boolean) => void;
  constructor(private d: PlayerInfoDeps) {}
  /** A client line; the install writes the header's line break as the two characters backslash and n. */
  line(k: keyof typeof INFO_STRINGS) { return (this.d.str(INFO_STRINGS[k][0]) ?? INFO_STRINGS[k][1]).replace(/\\n/g, '\n'); }
  private note(what: string) { this.log.push({ at: performance.now(), what }); if (this.log.length > 100) this.log.shift(); }

  onRpc(b: Uint8Array): boolean {
    const r = I.parsePlayerInfo(b);
    if (!r) return false;
    if (r.kind === 'details') {
      this.note(`<- 81 93 ${r.details.handle} status ${r.details.status.toString(16)}`);
      if (r.details.status === I.DETAILS_NOT_FOUND) { this.d.sys(`There is no one called ${r.details.handle || this.asked || 'that'}.`); this.details = null; }
      else { this.details = r.details; this.background = null; }
    } else if (r.kind === 'publicBackground') {
      this.background = r.text;
      this.note(`<- 81 98 ${r.text.length} bytes`);
    } else if (r.kind === 'ownBackground') {
      this.own = r.text;
      this.note(`<- 81 95 ${r.text.length} bytes`);
      if (this.ownFor === 'chat') this.d.sys(`${this.line('header')}\n${r.text}`);
      this.ownFor = null;
    } else {
      this.saving = false;
      this.note(`<- 81 97 ${r.ok ? 'saved' : 'refused'}`);
      this.d.sys(r.ok ? this.line('saved') : this.line('failed'));
      this.onSaved?.(r.ok);
    }
    this.d.changed?.();
    return true;
  }

  ask(handle: string, charId = 0) {
    this.asked = handle; this.details = null; this.background = null;
    this.d.send(I.detailsRecord(handle, charId), `81 92 details ${handle}`);
    this.d.changed?.();
  }
  /** Your own background: for the editor, or (/getbackground) printed in chat. */
  fetchOwn(forWhat: 'editor' | 'chat') {
    this.ownFor = forWhat; if (forWhat === 'editor') this.own = null;
    this.d.send(I.getBackgroundRecord(), '81 94 own background');
    if (forWhat === 'chat') this.d.sys(this.line('retrieving'));
    this.d.changed?.();
  }
  save(text: string) {
    if (this.saving) return false;
    this.saving = true;
    const recs = I.setBackgroundRecords(text);
    recs.forEach((r, i) => this.d.send(r, i === recs.length - 1 ? `81 96 save ${I.backgroundBytes(text).length} bytes (${recs.length - 1} upload record(s))` : `81 ${r[1].toString(16)} background upload`));
    this.d.changed?.();
    return true;
  }
}

export interface InfoWindowDeps {
  layout(k: keyof typeof INFO_LAYOUTS): Promise<UiaLayout | null>;
  traitName(trait: number): string;
  /** The player's view in sight (by handle): level and health. */
  vitals(handle: string): { level?: number; health?: number; maxHealth?: number } | null;
}

/**
 * The value fields (InfoPlayer_FullName …) are children of their labels ("Name:" …) and start 3 px after where the
 * label's text ends when drawn from its box edge (Name: 292 + 34 px → value 329). The labels carry a 4 px text inset
 * (params 0x14) that the values don't, which pushes "Name:" over the value's first pixels ("Name:Web Client"): each
 * value moves right by its label's inset, keeping the layout's 3 px gap.
 */
export function alignValuesToLabels(w: Win): string[] {
  const moved: string[] = [];
  for (const n of w.view.nodes) {
    const p = n.w.parent;
    const inset = p?.className === 'StaticText' ? (p.params[5] ?? 0) : 0;
    if (!/^InfoPlayer_/.test(n.w.name) || n.w.className !== 'StaticText' || !inset || inset >= 16) continue;
    w.view.rect(n.w.name, { x: n.w.x + inset, w: Math.max(1, n.w.w - inset) });
    moved.push(n.w.name);
  }
  return moved;
}

export class PlayerInfoWindows {
  info: Win | null = null;
  editor: Win | null = null;
  private text: HTMLTextAreaElement | null = null;
  constructor(private host: WinHost, private m: PlayerInfoModel, private d: InfoWindowDeps) {
    m.onSaved = (ok) => { if (ok) this.editor?.show(false); };
  }

  async showInfo() {
    if (!this.info) {
      const l = await this.d.layout('info');
      if (!l) { this.host.hud.state.sys('The player Info layout is not available in this install.'); return; }
      const w = (this.info = new Win(this.host, 'player-info', l, [INFO_LAYOUTS.info.root]));
      w.view.onClick('CUIButton-0', () => w.show(false));
      for (const n of ['InfoPlayer_PlaceholderHead', 'InfoPlayer_PlaceholderTitle']) w.view.show(n, false); // no portrait or title art here
      alignValuesToLabels(w);
    }
    this.info.show(true);
    this.render();
  }

  async showEditor() {
    if (!this.editor) {
      const l = await this.d.layout('editor');
      if (!l) { this.host.hud.state.sys('The Background Editor layout is not available in this install.'); return; }
      const w = (this.editor = new Win(this.host, 'background-editor', l, [INFO_LAYOUTS.editor.root]));
      const n = w.view.node('EDITBG_text_input')!;
      n.input?.remove();
      const t = (this.text = document.createElement('textarea'));
      t.className = 'uia-input mxo-background';
      Object.assign(t.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', resize: 'none', background: 'transparent', border: '0', outline: '0', color: '#fff', padding: '2px 4px', font: 'inherit', pointerEvents: 'auto' });
      t.maxLength = I.BACKGROUND_MAX;
      n.el.append(t);
      w.view.onClick('EDITBG_text_update', () => { if (this.text) this.m.save(this.text.value); this.render(); });
      w.view.onClick('EDITBG_text_clear', () => { if (this.text) this.text.value = ''; });
      for (const b of ['EDITBG_text_cancel', 'EDITBG_Button-close']) w.view.onClick(b, () => w.show(false));
      w.view.text('EDITBG_Title', this.m.line('editor'));
    }
    if (this.text) { this.text.value = ''; this.text.dataset.filled = ''; this.text.placeholder = this.m.line('retrieving'); }
    this.editor.show(true);
    this.m.fetchOwn('editor');
  }

  reset() { this.info?.show(false); this.editor?.show(false); this.info = this.editor = null; this.text = null; }

  render() {
    const w = this.info, d = this.m.details;
    if (w?.isOpen) {
      const v = w.view;
      if (!d) { for (const f of ['InfoPlayer_FullName', 'InfoPlayer_Handle', 'InfoPlayer_Level', 'InfoPlayer_Trait', 'InfoPlayer_CQPoints', 'InfoPlayer_Organization', 'InfoPlayer_Faction', 'InfoPlayer_Crew']) v.text(f, ''); v.text('InfoPlayer_MoreInfo', ''); }
      else {
        const vit = this.d.vitals(d.handle);
        v.text('InfoPlayer_FullName', `${d.first} ${d.last}`.trim());
        v.text('InfoPlayer_Handle', d.handle);
        v.text('InfoPlayer_Level', vit?.level ? String(vit.level) : '');
        v.progress('InfoPlayer_Health', vit?.maxHealth ? (vit.health ?? 0) / vit.maxHealth : 0);
        v.text('InfoPlayer_Trait', this.d.traitName(d.trait));
        v.text('InfoPlayer_CQPoints', String(d.conquest));
        v.text('InfoPlayer_Organization', ORGS[d.alignment] ?? `organization ${d.alignment}`);
        v.text('InfoPlayer_Faction', d.faction ?? '');
        v.text('InfoPlayer_Crew', d.crew ?? '');
        v.text('InfoPlayer_MoreInfo', this.m.background ?? '');
      }
    }
    if (this.editor?.isOpen && this.text && this.m.own !== null && this.text.dataset.filled !== '1') {
      this.text.value = this.m.own; this.text.dataset.filled = '1';
    }
    if (this.editor && !this.editor.isOpen && this.text) this.text.dataset.filled = '';
    this.editor?.view.disabled('EDITBG_text_update', this.m.saving);
  }
}
