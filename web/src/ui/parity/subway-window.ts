/**
 * The subway map window: the stock SubwayMapUI.uia (`SubwayMapWindow`: SMDistrictName, TimeToDeparture, the
 * SubwayMapImage area, Back "Previous", GO "Accept", Cancel), over ./subway-model.ts.
 *
 * The layout's map image has no texture of its own (the client fills SubwayMapImage at runtime) and its four station
 * markers are UI FX widgets, which this client doesn't draw. The map area is therefore drawn here from the district's
 * NETS data: every named line in its colour along its tracks (CTNS), a dot per station, a square per link to another
 * district, "you are here", the selection and the hovered station, laid out by the connectors' own world positions
 * (x to the right, z up, as the Map window). That drawing is ours; the window, its buttons and texts are the stock ones.
 */
import { subwayWorld, type SubwayLine } from '../../formats/nets';
import { fmtDeparture } from '../../net/subway';
import { Win, type WinHost } from '../s8social/win';
import type { UiaLayout } from '../../formats/uia';
import { isStation, sameStation, type SubwayMap } from './subway-model';

export const SUBWAY_LAYOUT = { rid: 0x3200054d, root: 'SubwayMapWindow' } as const;

/** Line colours by the line's name (st_subway_networks: Red, Green, Blue, Orange, Yellow, Purple, Black Line). */
const LINE_COLOURS: [RegExp, string][] = [
  [/red/i, '#e8423a'], [/green/i, '#3fcf5a'], [/blue/i, '#3a8cff'], [/yellow/i, '#f5d33a'],
  [/orange/i, '#ff9a2e'], [/purple/i, '#b35cff'], [/black/i, '#9aa0a6'],
];
export const lineColour = (name: string | undefined) => LINE_COLOURS.find(([r]) => r.test(name ?? ''))?.[1] ?? '#b0b0b0';

/** "Richland - Tabor Park [ Red Line ]" → "Tabor Park"; a link connector keeps its district name. */
export function shortStationName(s: string | undefined): string {
  if (!s) return '';
  const t = s.replace(/\s*\[[^\]]*\]\s*$/, '').trim();
  const dash = t.indexOf(' - ');
  return dash >= 0 ? t.slice(dash + 3) : t;
}

export interface MapPoint { line: number; connector: number; x: number; y: number; link: boolean }

/** Screen positions (in a size × size box with `pad`) of the named lines' connectors. */
export function layoutStations(lines: SubwayLine[], size = 512, pad = 44): MapPoint[] {
  const shown = lines.filter((l) => l.nameId && l.connectors.length);
  const all = shown.flatMap((l) => l.connectors);
  if (!all.length) return [];
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const c of all) { x0 = Math.min(x0, c.pos[0]); x1 = Math.max(x1, c.pos[0]); z0 = Math.min(z0, c.pos[2]); z1 = Math.max(z1, c.pos[2]); }
  const span = Math.max(x1 - x0, z1 - z0, 1);
  const k = (size - 2 * pad) / span;
  const ox = pad + ((size - 2 * pad) - (x1 - x0) * k) / 2, oy = pad + ((size - 2 * pad) - (z1 - z0) * k) / 2;
  return shown.flatMap((l) => l.connectors.map((c) => ({ line: l.index, connector: c.index, x: ox + (c.pos[0] - x0) * k, y: oy + (z1 - c.pos[2]) * k, link: !!c.link })));
}

export class SubwayWindow {
  win: Win | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private points: MapPoint[] = [];
  private hover: { line: number; connector: number } | null = null;
  constructor(private host: WinHost, private map: SubwayMap, private layout: () => Promise<UiaLayout | null>, private names: (rid: number, id: number) => string | undefined) {}

  async sync() {
    const v = this.map.view;
    if (!v) { this.win?.show(false); return; }
    if (!this.win) {
      const l = await this.layout();
      if (!l || this.win) { this.render(); return; }
      const w = (this.win = new Win(this.host, 'subway', l));
      for (const fx of ['CUIFX-Selectable_Station', 'CUIFX-You_Are_Here', 'CUIFX-Selected_Station', 'CUIFX-Highlighted_Station']) w.view.show(fx, false);
      w.view.onClick('Back', () => this.map.back());
      w.view.onClick('GO', () => this.map.go());
      w.view.onClick('Cancel', () => this.map.cancel());
      const area = w.view.content('SubwayMapImage', 'mxo-subway');
      if (area) {
        const c = (this.canvas = document.createElement('canvas'));
        c.width = c.height = 512;
        Object.assign(c.style, { width: '100%', height: '100%', display: 'block', cursor: 'pointer' });
        c.addEventListener('mousemove', (e) => { const p = this.hit(e); if (p?.line !== this.hover?.line || p?.connector !== this.hover?.connector) { this.hover = p; this.draw(); } });
        c.addEventListener('mouseleave', () => { this.hover = null; this.draw(); });
        c.addEventListener('click', (e) => { const p = this.hit(e); if (p) void this.map.pick(p.line, p.connector); });
        area.style.overflow = 'hidden';
        area.append(c);
      }
    }
    this.win.show(true);
    this.render();
  }

  private hit(e: MouseEvent): { line: number; connector: number } | null {
    const c = this.canvas!;
    const r = c.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * c.width, y = ((e.clientY - r.top) / r.height) * c.height;
    let best: MapPoint | null = null, bd = 14;
    for (const p of this.points) { const d = Math.hypot(p.x - x, p.y - y); if (d < bd) { bd = d; best = p; } }
    return best ? { line: best.line, connector: best.connector } : null;
  }

  render() {
    const v = this.map.view, w = this.win;
    if (!v || !w) return;
    w.view.text('SMDistrictName', subwayWorld(v.world)?.name ?? `World ${v.world}`);
    w.view.text('TimeToDeparture', fmtDeparture(this.map.countdown));
    w.view.disabled('Back', !this.map.history.length);
    w.view.disabled('GO', !this.map.selected);
    this.draw();
  }

  private draw() {
    const v = this.map.view, c = this.canvas;
    if (!v || !c) return;
    const g = c.getContext('2d');
    if (!g) return;
    const S = c.width;
    g.fillStyle = 'rgba(0, 0, 0, 0.82)'; g.fillRect(0, 0, S, S);
    this.points = layoutStations(v.lines, S);
    const at = new Map(this.points.map((p) => [`${p.line}/${p.connector}`, p]));
    const lineName = (l: SubwayLine) => this.names(0x32000518, l.nameId);
    // Tracks: CTNS pairs, else the connectors in file order.
    for (const l of v.lines) {
      if (!l.nameId) continue;
      const pairs = l.tracks.length ? l.tracks : l.connectors.slice(1).map((c, i) => [i, c.index] as [number, number]);
      g.strokeStyle = lineColour(lineName(l)); g.lineWidth = l.index === v.focusLine ? 6 : 4; g.lineCap = 'round';
      for (const [a, b] of pairs) {
        const p = at.get(`${l.index}/${a}`), q = at.get(`${l.index}/${b}`);
        if (!p || !q) continue;
        g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(q.x, q.y); g.stroke();
      }
    }
    g.font = '12px "Franklin Gothic Medium", Arial, sans-serif'; g.textBaseline = 'middle';
    for (const p of this.points) {
      const l = v.lines.find((x) => x.index === p.line)!, cn = l.connectors[p.connector];
      const ref = { world: v.world, line: p.line, connector: p.connector };
      const here = sameStation(ref, this.map.here), sel = sameStation(ref, this.map.selected);
      const hov = this.hover?.line === p.line && this.hover?.connector === p.connector;
      const usable = isStation(l, cn, v.world) || (p.link && cn.link !== v.world);
      const col = lineColour(lineName(l));
      g.lineWidth = 2;
      g.fillStyle = here ? '#40ff40' : sel ? '#ffe070' : hov && usable ? '#ffffff' : '#101010';
      g.strokeStyle = here ? '#d0ffd0' : sel ? '#fff3b0' : col;
      const r = here || sel || hov ? 8 : 6;
      g.beginPath();
      if (p.link && cn.link !== v.world) g.rect(p.x - r, p.y - r, r * 2, r * 2); else g.arc(p.x, p.y, r, 0, Math.PI * 2);
      g.fill(); g.stroke();
      const label = shortStationName(this.names(0x32000519, cn.nameId)) || (p.link ? subwayWorld(cn.link)?.name ?? '' : '');
      if (label) {
        g.fillStyle = here ? '#90ff90' : sel ? '#ffe070' : usable ? '#e8e8e8' : '#8a8a8a';
        const left = p.x > S * 0.7;
        g.textAlign = left ? 'right' : 'left';
        g.fillText(here ? `${label} (you are here)` : label, p.x + (left ? -12 : 12), p.y);
      }
    }
  }
}
