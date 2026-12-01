/**
 * The collector dialog: the stock collector.uia over ./collector-model.ts.
 *  - `Col_Base`: the collector's text (Col_Label_Text), "Give" (Col_Tree_Give_Items: the set's required items, with how
 *    many the bag holds) and "Get" (Col_Tree_Get_Items: the prizes; with several sets, a click picks the set), Accept
 *    (Col_Button_Accept, 81 16) and Close (Col_Button_Close and the title bar's Col_Button_Close2, 81 17).
 *  - `Col_Base_2`: the closing text after an exchange (81 17 … 01), dismissed by its button.
 */
import type { UiaLayout } from '../../formats/uia';
import type { Named } from '../data';
import { Win, colorOf, listIn, row, type WinHost } from '../s8social/win';
import type { CollectorModel } from './collector-model';

export const COLLECTOR_LAYOUT = { rid: 0x80000003, root: 'Col_Base' } as const;

export class CollectorWindow {
  win: Win | null = null;
  closingWin: Win | null = null;
  constructor(private host: WinHost, private m: CollectorModel, private layout: () => Promise<UiaLayout | null>, private named: (goid: number) => Named, private str: (id: number) => string | undefined) {}

  async sync() {
    const l = (this.m.view || this.m.closing !== null) ? await this.layout() : null;
    if (this.m.view) {
      if (!l) { this.host.hud.state.sys('The collector layout is not available in this install.'); this.m.close('no layout'); return; }
      if (!this.win) {
        const w = (this.win = new Win(this.host, 'collector', l, ['Col_Base']));
        w.view.onClick('Col_Button_Accept', () => this.m.accept());
        w.view.onClick('Col_Button_Close', () => this.m.close());
        w.view.onClick('Col_Button_Close2', () => this.m.close());
      }
      this.win.show(true);
    } else this.win?.show(false);
    if (this.m.closing !== null && l) {
      if (!this.closingWin) {
        const w = (this.closingWin = new Win(this.host, 'collector-closing', l, ['Col_Base_2']));
        for (const b of ['Col_Button_Accept_2', 'Col_Button_Close_2', 'Col_Button_Close2']) w.view.onClick(b, () => this.m.dismissClosing());
      }
      this.closingWin.show(true);
    } else this.closingWin?.show(false);
    this.render();
  }

  /** Drop the windows (the HUD's view changed: they are drawn again with its context). */
  reset() { this.win?.show(false); this.closingWin?.show(false); this.win = this.closingWin = null; }

  render() {
    const hud = this.host.hud, m = this.m, v = m.view;
    const w = this.win;
    if (v && w?.isOpen) {
      w.view.text('Col_Label_Text', this.str(m.text()) ?? '');
      const give = listIn(w, 'Col_Tree_Give_Items', 'Col_Slider_Give');
      const set = m.set();
      give.replaceChildren(...[...(set?.required ?? [])].map(([goid, n]) => {
        const it = this.named(goid), have = m.count(goid);
        return row(hud, `${it.name}${n > 1 ? ' ×' + n : ''}`, { icon: it.icon, right: `${Math.min(have, n)}/${n}`, title: it.description, color: have >= n ? undefined : colorOf(hud, 'Text_Disabled', '#888') });
      }));
      const get = listIn(w, 'Col_Tree_Get_Items', 'CUISlider-1');
      get.replaceChildren(...v.sets.flatMap((s) => s.prizes.map((goid) => {
        const it = this.named(goid);
        return row(hud, it.name, { icon: it.icon, title: it.description, selected: v.sets.length > 1 && s.index === m.selected, onclick: v.sets.length > 1 ? () => m.select(s.index) : undefined });
      })));
      w.view.disabled('Col_Button_Accept', m.exchanging || !m.ready());
    }
    const c = this.closingWin;
    if (m.closing !== null && c?.isOpen) c.view.text('Col_Label_Text_2', this.str(m.closing) ?? '');
  }
}
