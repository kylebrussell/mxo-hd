/**
 * The stock hardline windows' state, apart from their DOM (docs/PARITY-GAPS.md #10; the windows: ./hardline-window.ts).
 *
 * The booth menu (PopupMenu.uia, right-click on a hardline booth in the stock client). client.dll adds the hardline's
 * own entries at 0x625fd620 (Marketplace 'IGMp' 0x01000346, Hardlines 'IGHl' 0x02000042, Abilities 'IGAb'
 * 0x010001f5, in that order, each with the booth's hardline), and the popup dispatcher (0x62022c29 …) runs them:
 * 'IGHl' opens InGame_HardlineSelection.uia. Loading Area (0x01000329), Upload (0x010002de) and Exit (0x010002dd) are
 * the booth's own uses (80 c8 <booth> 05 / 04 / 03). The order of the six is the stock menu's as the lane was given
 * it: Marketplace, Loading Area, Hardlines, Upload, Abilities, Exit.
 *
 * The exit prompt (client.dll 0x6216bd60, on the server's 80 fb): a Yes/No MessageBox titled "Loading Area"
 * (0x01000329) "Do you wish to re-enter the Loading Area?" (0x01000429), tag 'EtLA'; or "Quit Game" (0x01000427)
 * "Do you wish to leave the Matrix?" (0x01000428), tag 'QtGm'.
 *
 * InGame_HardlineSelection.uia's buttons (client.dll 0x62036b0c): Teleport ('IGHt') takes the selected hardline;
 * the hardline you stand at says "You are already at that hardline." (0x3a0000d2) and keeps the window, any other
 * sends 81 8e and closes it (window 0x69). Close ('IGHC') closes. The map buttons pan ('MPCL'/'MPCR'/'MPCU'/'MPCD',
 * 10 units a click) and zoom ('LPZI'/'LPZO').
 */

export type V3 = [number, number, number];

/** Client strings (stringtable_client). */
export const HL_STR = {
  marketplace: 0x01000346, loadingArea: 0x01000329, hardlines: 0x02000042, upload: 0x010002de, abilities: 0x010001f5, exit: 0x010002dd,
  quitGame: 0x01000427, leaveMatrix: 0x01000428, reenterLoadingArea: 0x01000429,
  alreadyThere: 0x3a0000d2, teleport: 0x2800003a, close: 0x01000001, jackIn: 0x0100002b,
} as const;

export type BoothAction = 'marketplace' | 'loadingArea' | 'hardlines' | 'upload' | 'abilities' | 'exit';
/** The booth menu, in the stock order, with the client's labels. */
export const BOOTH_MENU: readonly { action: BoothAction; str: number; fallback: string }[] = [
  { action: 'marketplace', str: HL_STR.marketplace, fallback: 'Marketplace' },
  { action: 'loadingArea', str: HL_STR.loadingArea, fallback: 'Loading Area' },
  { action: 'hardlines', str: HL_STR.hardlines, fallback: 'Hardlines' },
  { action: 'upload', str: HL_STR.upload, fallback: 'Upload' },
  { action: 'abilities', str: HL_STR.abilities, fallback: 'Abilities' },
  { action: 'exit', str: HL_STR.exit, fallback: 'Exit' },
];

/** The exit prompt's title and text for 80 fb (to the Loading Area, or jacking out at the hardline). */
export function exitPromptText(toLoadingArea: boolean, str: (id: number) => string | undefined) {
  return toLoadingArea
    ? { title: str(HL_STR.loadingArea) ?? 'Loading Area', text: str(HL_STR.reenterLoadingArea) ?? 'Do you wish to re-enter the Loading Area?' }
    : { title: str(HL_STR.quitGame) ?? 'Quit Game', text: str(HL_STR.leaveMatrix) ?? 'Do you wish to leave the Matrix?' };
}

/** atlas.xml's district pages by hardline network key (Richland, Downtown, International). */
export const DISTRICT_PAGE: Record<number, number> = { 1: 0xaa000001, 2: 0xaa000003, 3: 0xaa000004 };

export interface HlEntry { id: number; name: string; pos?: V3 }
export interface HlDistrict { logical: number; name: string; hardlines: HlEntry[] }
export interface HlRef { logical: number; hardline: number }

export type HlRow =
  | { kind: 'district'; logical: number; name: string; open: boolean; depth: 0 }
  | { kind: 'hardline'; logical: number; id: number; name: string; selected: boolean; here: boolean; depth: 1 };

export type TeleportResult = { ok: true; from: HlRef | null; to: HlRef } | { ok: false; why: 'none' | 'same' };

/** The hardline tree (districts and their hardlines), the selection and the map's view. */
export class HardlineSelection {
  districts: HlDistrict[] = [];
  /** The hardline we stand at (the booth's), null in the Loading Area. */
  from: HlRef | null = null;
  selected: HlRef | null = null;
  readonly open = new Set<number>();
  /** The map: which district page, its centre (0..1 page units) and zoom (1 = the whole page). */
  map = { logical: 1, cx: 0.5, cy: 0.5, zoom: 1 };

  set(districts: HlDistrict[], from: HlRef | null, current?: number) {
    this.districts = districts;
    this.from = from;
    this.selected = null;
    this.open.clear();
    const home = from?.logical ?? current ?? districts[0]?.logical;
    if (home !== undefined) { this.open.add(home); this.showDistrict(home); }
  }

  district(logical: number) { return this.districts.find((d) => d.logical === logical); }
  entry(r: HlRef | null) { return r ? this.district(r.logical)?.hardlines.find((h) => h.id === r.hardline) : undefined; }

  rows(): HlRow[] {
    const out: HlRow[] = [];
    for (const d of this.districts) {
      const open = this.open.has(d.logical);
      out.push({ kind: 'district', logical: d.logical, name: d.name, open, depth: 0 });
      if (open) for (const h of d.hardlines) out.push({
        kind: 'hardline', logical: d.logical, id: h.id, name: h.name || `Hardline ${h.id}`, depth: 1,
        selected: this.selected?.logical === d.logical && this.selected.hardline === h.id,
        here: this.from?.logical === d.logical && this.from.hardline === h.id,
      });
    }
    return out;
  }

  toggle(logical: number) {
    if (this.open.has(logical)) this.open.delete(logical); else this.open.add(logical);
    this.showDistrict(logical);
  }
  select(logical: number, hardline: number) {
    if (!this.district(logical)?.hardlines.some((h) => h.id === hardline)) return false;
    this.selected = { logical, hardline };
    this.open.add(logical);
    this.showDistrict(logical);
    return true;
  }
  /** Teleport ('IGHt'): the selection, unless it is where we stand. */
  teleport(): TeleportResult {
    const s = this.selected;
    if (!s) return { ok: false, why: 'none' };
    if (this.from && this.from.logical === s.logical && this.from.hardline === s.hardline) return { ok: false, why: 'same' };
    return { ok: true, from: this.from, to: s };
  }

  showDistrict(logical: number) { if (this.map.logical !== logical) this.map = { logical, cx: 0.5, cy: 0.5, zoom: 1 }; }
  /** The map buttons: pan by 10 of the map's 300 px at the current zoom, zoom by two (1..8). */
  pan(dx: number, dy: number, px = 300) {
    const span = 1 / this.map.zoom, step = (10 / px) * span;
    this.map.cx = clampCentre(this.map.cx + dx * step, span);
    this.map.cy = clampCentre(this.map.cy + dy * step, span);
  }
  zoom(dir: 1 | -1) {
    this.map.zoom = Math.max(1, Math.min(8, this.map.zoom * (dir > 0 ? 2 : 0.5)));
    const span = 1 / this.map.zoom;
    this.map.cx = clampCentre(this.map.cx, span);
    this.map.cy = clampCentre(this.map.cy, span);
  }
  /** The page window the map shows: [u0, v0, span]. */
  view(): [number, number, number] {
    const span = 1 / this.map.zoom;
    return [this.map.cx - span / 2, this.map.cy - span / 2, span];
  }
}
const clampCentre = (c: number, span: number) => Math.max(span / 2, Math.min(1 - span / 2, c));
