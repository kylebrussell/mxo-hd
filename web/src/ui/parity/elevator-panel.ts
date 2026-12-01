/**
 * The stock elevator panel, ElevatorPanel.uia (docs/PARITY-GAPS.md #15), as client.dll 7.6005's viewelevator.cpp
 * draws it (view 0x30). It replaces the HTML floor list play.ts showed (src/game/session-panel.ts keeps it as the fallback).
 *  - Setup (0x620ae560, first and last floor): the page holds 5 rows of 1–4 columns; the column count is the one whose
 *    page size (5, 10, 15, 20) leaves the fullest last page (the largest remainder of the floor count). The first page
 *    starts at the first floor.
 *  - A page (0x620ad5c0) clones Elevator_Frame_Accept once per floor into Elevator_Image_Buttons, rows from the bottom,
 *    the gaps spread evenly (0x620ad9f3). A floor above 1 and not above the top one gets ElAc with its number; others
 *    are drawn off. Floors under 10 show one 32×32 cell of the panel texture (x 288 + (n % 5)·33, y 399 + ⌊n / 5⌋·33),
 *    two-digit floors two 16×32 digits (x 2 + d·17, y 465).
 *  - Previous / Next (ElPv / ElNx) show when there is a page that way, with its range in small digits (x 342 + d·14).
 *  - The floor display (Elevator_Floor_Tens / _Ones): big digits (x 68 + d·22, y 429, 21×35); the lobby (1) is the
 *    "L" cell (x 46) without tens; the arrow (x 24 up, 2 down) while a ride is under way.
 *  - Accept on a floor, Lobby (floor 1) and Mission (not shown here: the web has no mission floor) send 81 40 <floor u16> (0x620ae680) and close; Cancel closes.
 */
import type { UiaLayout, UiaWidget } from '../../formats/uia';
import { spriteStyle, type Rect } from '../uia/art';
import { UiaView, layoutTextures } from '../uia/render';
import { Win, type WinHost } from '../s8social/win';
import { layoutByRid } from './mount';

export const ELEVATOR_LAYOUT = { rid: 0x02000077, root: 'Elevator_MainWindow' } as const;
export const ROWS = 5;

/** The column count client.dll picks for floors first..last (0x620ae580); 4 when every page size divides evenly. */
export function columnsFor(first: number, last: number) {
  const n = last - first;
  let cols = 0, best = 0;
  for (let c = 1; c <= 4; c++) { const r = n % (ROWS * c); if (r > best) { best = r; cols = c; } }
  return cols || 4;
}

/** Texture cells (panel texture c00000d6). */
export const bigDigit = (d: number): Rect => ({ x: 68 + d * 22, y: 429, w: 21, h: 35 });
export const LOBBY_CELL: Rect = { x: 46, y: 429, w: 21, h: 35 };
export const arrowCell = (up: boolean): Rect => ({ x: up ? 24 : 2, y: 429, w: 21, h: 35 });
export const smallDigit = (d: number, y: number, w: number, h: number): Rect => ({ x: 342 + d * 14, y, w, h });
/** A floor's number on its button: one 32×32 cell under 10, else two 16×32 digits. */
export function floorCells(n: number): Rect[] {
  if (n < 10) return [{ x: 288 + (n % 5) * 33, y: 399 + Math.floor(n / 5) * 33, w: 32, h: 32 }];
  return [Math.floor(n / 10) % 10, n % 10].map((d) => ({ x: 2 + d * 17, y: 465, w: 16, h: 32 }));
}

export interface ElevatorPage {
  first: number; last: number; cols: number; size: number; start: number;
  /** Cells bottom-up, row-major: the floor and whether it can be picked. */
  cells: { floor: number; live: boolean; col: number; row: number }[];
  prev: { from: number; to: number } | null;
  next: { from: number; to: number } | null;
}
/** One page from `start` (0x620ad5c0). */
export function elevatorPage(first: number, last: number, start = first): ElevatorPage {
  const cols = columnsFor(first, last), size = cols * ROWS;
  const cells = Array.from({ length: size }, (_, i) => { const floor = start + i; return { floor, live: floor > 1 && floor <= last, col: i % cols, row: Math.floor(i / cols) }; });
  const prev = first < start ? { from: Math.max(first, start - size), to: start - 1 } : null;
  const top = Math.min(last, start + size - 1);
  const next = last > top ? { from: top + 1, to: Math.min(last, top + size) } : null;
  return { first, last, cols, size, start, cells, prev, next };
}

export interface ElevatorOpenOptions {
  /** Floors 1..last of this shaft, and the one we are on. */
  last: number; here: number;
  pick(floor: number): void;
  cancel(): void;
}

export class ElevatorWindow {
  win: Win | null = null;
  page: ElevatorPage | null = null;
  private opts: ElevatorOpenOptions | null = null;
  private layout: () => Promise<UiaLayout | null>;
  private cellViews: UiaView[] = [];
  private frameW: UiaWidget | null = null;
  private cols = 0;

  constructor(private host: WinHost) {
    this.layout = layoutByRid(() => host.store, ELEVATOR_LAYOUT);
  }
  get isOpen() { return !!this.win?.isOpen; }

  /** Opens the panel; false when the install has no ElevatorPanel.uia (the caller falls back). */
  async open(o: ElevatorOpenOptions): Promise<boolean> {
    const l = await this.layout();
    if (!l) return false;
    this.opts = o;
    if (!this.win) {
      // Everything is cut from one panel texture (c00000d6): have it before the window is skinned.
      await this.host.ctx().art.preload(layoutTextures(l)).catch(() => undefined);
      const w = (this.win = new Win(this.host, 'elevator', l, [ELEVATOR_LAYOUT.root]));
      const v = w.view;
      this.frameW = l.widgets.find((x) => x.name === 'Elevator_Frame_Accept') ?? null;
      v.show('Elevator_Frame_Accept', false); // the template the floor buttons are cloned from
      v.onClick('Elevator_Button_Cancel', () => this.cancel());
      v.onClick('Elevator_Button_Lobby', () => this.pick(1));
      v.onClick('Elevator_Button_Next', () => { if (this.page?.next) this.showPage(this.page.next.from); });
      v.onClick('Elevator_Button_Previous', () => { if (this.page?.prev) this.showPage(this.page.prev.from); });
      // Mission (ElMi) rides to the mission's floor, which nothing the web knows gives: not shown (it sits over the
      // grid's top row once the window is wider than its design width).
      v.show('Elevator_Button_Mission', false);
      // The digits are cut from the panel texture: draw them again once it has loaded.
      w.redrawArt = () => { if (this.page && this.win?.isOpen) this.showPage(this.page.start); };
    }
    this.win.show(true);
    this.showPage(1);
    return true;
  }
  close() { this.win?.show(false); this.opts = null; }
  cancel() { const o = this.opts; this.close(); o?.cancel(); }
  pick(floor: number) {
    const o = this.opts;
    if (!o || floor < 1 || floor > o.last) return false;
    this.close();
    o.pick(floor);
    return true;
  }
  /** The live button of a floor on the page showing (for checks). */
  button(floor: number) { return this.win?.view.el.querySelector<HTMLElement>(`[data-floor="${floor}"] [data-name="Elevator_Button_Accept"]`) ?? null; }

  private sprite(el: HTMLElement, rid: number, r: Rect, w = r.w, h = r.h) {
    const tex = this.host.ctx().art.get(rid);
    if (!tex) return;
    const st = spriteStyle(tex, r, w, h);
    Object.assign(el.style, { backgroundImage: `url("${tex.url}")`, backgroundSize: st.size, backgroundPosition: st.position, backgroundRepeat: 'no-repeat' });
  }
  private ridOf(name: string) { return this.win?.view.node(name)?.w.images.find((i) => i.rid)?.rid ?? 0; }

  showPage(start: number) {
    const o = this.opts, w = this.win;
    if (!o || !w) return;
    const v = w.view;
    const p = (this.page = elevatorPage(1, o.last, start));
    const rid = this.ridOf('Elevator_Floor_Ones');
    // The window is (columns + 1) × 83 wide, centred (0x620ae616); its parts follow their SnapTo corners.
    const main = v.node('Elevator_MainWindow');
    if (main && this.cols !== p.cols) {
      this.cols = p.cols;
      const W = (p.cols + 1) * 83;
      v.resize('Elevator_MainWindow', W, main.w.h);
      main.el.style.left = Math.round((main.w.w - W) / 2) + 'px';
    }
    // The floor display.
    const ones = v.node('Elevator_Floor_Ones'), tens = v.node('Elevator_Floor_Tens');
    if (ones) this.sprite(ones.el, rid, o.here === 1 ? LOBBY_CELL : bigDigit(o.here % 10));
    if (tens) { v.show('Elevator_Floor_Tens', o.here !== 1); this.sprite(tens.el, rid, bigDigit(Math.floor(o.here / 10) % 10)); }
    v.show('Elevator_Floor_Arrow', false);
    // Previous / Next with their ranges.
    for (const [side, r] of [['Previous', p.prev], ['Next', p.next]] as const) {
      v.show(`Elevator_Frame_${side}`, !!r);
      if (!r) continue;
      for (const [part, n] of [['From_Tens', Math.floor(r.from / 10)], ['From_Ones', r.from % 10], ['To_Tens', Math.floor(r.to / 10)], ['To_Ones', r.to % 10]] as const) {
        const node = v.node(`Elevator_${part}_${side}`);
        const im = node?.w.images.find((i) => i.rid);
        if (node && im) this.sprite(node.el, im.rid, smallDigit(n % 10, im.src.y, im.src.w, im.src.h), node.w.w, node.w.h);
      }
    }
    // The floor buttons, cloned from Elevator_Frame_Accept into Elevator_Image_Buttons, rows from the bottom.
    for (const c of this.cellViews) c.destroy();
    this.cellViews = [];
    const area = v.node('Elevator_Image_Buttons'), fw = this.frameW;
    if (!area || !fw) return;
    const A = area.cur, rowsGap = (A.h - fw.h * ROWS) / (ROWS + 1), colGap = (A.w - fw.w * p.cols) / (p.cols + 1);
    for (const cell of p.cells) {
      const cv = new UiaView(v.layout, this.host.ctx(), [fw], `elevator-floor-${cell.floor}`);
      cv.el.dataset.floor = String(cell.floor);
      const x = colGap + (fw.w + colGap) * cell.col, y = A.h - (fw.h + rowsGap) * (cell.row + 1);
      Object.assign(cv.el.style, { left: Math.round(x) + 'px', top: Math.round(y) + 'px', pointerEvents: 'auto' });
      const num = cv.node('Elevator_Number_Accept');
      if (cell.live) {
        cv.onClick('Elevator_Button_Accept', () => this.pick(cell.floor));
        if (num) {
          const cells = floorCells(cell.floor);
          num.el.style.backgroundImage = 'none';
          num.el.replaceChildren(...cells.map((r, i) => {
            const d = document.createElement('i');
            Object.assign(d.style, { position: 'absolute', top: '0', left: (cells.length === 1 ? 0 : i * 16) + 'px', width: r.w + 'px', height: r.h + 'px' });
            this.sprite(d, rid, r);
            return d;
          }));
        }
      } else {
        cv.disabled('Elevator_Button_Accept', true);
        if (num) { num.el.style.backgroundImage = 'none'; num.el.replaceChildren(); }
      }
      area.el.append(cv.el);
      this.cellViews.push(cv);
    }
  }
  reset() { this.close(); for (const c of this.cellViews) c.destroy(); this.cellViews = []; this.win = null; this.cols = 0; }
}
