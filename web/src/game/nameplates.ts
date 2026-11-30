/**
 * Nameplates: a DOM overlay of labels projected from world positions with the renderer's view-projection
 * (reversed-Z, so clip w is the view depth). Labels behind the camera, beyond `maxDistance` or marked occluded (the
 * caller's depth test, src/game/occlusion.ts) are hidden.
 */
import { readabilityPrefs, readableColor, showPlate, type PlateRelation } from '../ui/readability-prefs';
import '../ui/readability.css';

export type V3 = [number, number, number];

/** occluded: hidden behind the world (src/game/occlusion.ts). */
export interface Plate {
  text: string; kind: string; pos: V3; occluded?: boolean;
  relation?: PlateRelation; health?: number; maxHealth?: number; levelDifference?: number;
}

/** A plate's DOM and the style values last written to it (docs/PERF.md: written only when they change). */
interface PlateEl {
  plate: HTMLDivElement; name: HTMLSpanElement; meter: HTMLProgressElement;
  shown: boolean; x: number; y: number; opacity: number; fontSize: string; color: string;
  meterHidden: boolean; max: number; value: number;
}

export class Nameplates {
  private els = new Map<number, PlateEl>();
  private reading = readabilityPrefs();
  get maxDistance() { return this.reading.prefs.plates.distance * 100; }
  /** Height above the server position (which is 95 above the floor) where the label sits. */
  lift = 120;
  private pt: V3 = [0, 0, 0];
  private at: [number, number] = [0, 0];

  constructor(private root: HTMLElement) {
    root.classList.add('mxo-nameplates');
    root.style.position = 'fixed';
    root.style.inset = '0';
    root.style.pointerEvents = 'none';
    root.style.overflow = 'hidden';
  }

  remove(id: number) { this.els.get(id)?.plate.remove(); this.els.delete(id); }
  clear() { for (const id of [...this.els.keys()]) this.remove(id); }

  /**
   * Lays out the given plates for this frame; ids not given are removed. Returns how many are on screen.
   * docs/PERF.md: every style is written only when its value changes (position to 0.1 px, opacity to 1/100), so a
   * still plate costs the browser no style recalculation, and a moving one only its transform.
   */
  layout(plates: Map<number, Plate>, viewProj: Float32Array, eye: V3, width: number, height: number): number {
    for (const id of this.els.keys()) if (!plates.has(id)) this.remove(id);
    const prefs = this.reading.prefs, distance = this.maxDistance;
    const fontSize = 12 * prefs.textScale + 'px';
    let shown = 0;
    for (const [id, p] of plates) {
      const relation = p.relation ?? 'neutral';
      const npc = p.kind === 'npc' || p.kind === 'vendor' || p.kind === 'vendor-target';
      const pt = this.pt;
      pt[0] = p.pos[0]; pt[1] = p.pos[1] + this.lift; pt[2] = p.pos[2];
      const s = project(viewProj, pt, width, height, this.at);
      const d = Math.hypot(p.pos[0] - eye[0], p.pos[1] - eye[1], p.pos[2] - eye[2]);
      if (!s || d > distance || p.occluded || !showPlate(prefs.plates, npc, relation)) {
        const el = this.els.get(id);
        if (el?.shown) { el.plate.style.display = 'none'; el.shown = false; }
        continue;
      }
      let el = this.els.get(id);
      if (!el) {
        const plate = document.createElement('div');
        const name = document.createElement('span');
        const meter = document.createElement('progress');
        plate.className = 'plate';
        plate.style.display = 'none';
        plate.append(name, meter);
        this.root.append(plate);
        el = { plate, name, meter, shown: false, x: NaN, y: NaN, opacity: NaN, fontSize: '', color: '', meterHidden: false, max: NaN, value: NaN };
        this.els.set(id, el);
      }
      const { plate, name, meter } = el;
      if (name.textContent !== p.text) name.textContent = p.text;
      if (plate.dataset.kind !== p.kind) plate.dataset.kind = p.kind;
      if (plate.dataset.relation !== relation) plate.dataset.relation = relation;
      const meterHidden = !prefs.plates.health || !p.maxHealth || p.health === undefined;
      if (meterHidden !== el.meterHidden) { meter.hidden = meterHidden; el.meterHidden = meterHidden; }
      if (!meterHidden && p.maxHealth !== undefined && p.health !== undefined && (p.maxHealth !== el.max || p.health !== el.value)) {
        meter.max = p.maxHealth;
        meter.value = p.health;
        meter.setAttribute('aria-label', `${p.text} health: ${p.health} of ${p.maxHealth}`);
        el.max = p.maxHealth; el.value = p.health;
      }
      if (fontSize !== el.fontSize) { plate.style.fontSize = fontSize; el.fontSize = fontSize; }
      const color = prefs.safePalette ? readableColor(relation, p.levelDifference) : '';
      if (color !== el.color) { plate.style.color = color; el.color = color; }
      if (!el.shown) { plate.style.display = ''; el.shown = true; }
      const x = Math.round(s[0] * 10) / 10, y = Math.round(s[1] * 10) / 10;
      if (x !== el.x || y !== el.y) {
        plate.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
        el.x = x; el.y = y;
      }
      const opacity = Math.round(Math.max(0.35, 1 - d / distance) * 100) / 100;
      if (opacity !== el.opacity) { plate.style.opacity = String(opacity); el.opacity = opacity; }
      shown++;
    }
    return shown;
  }
}

/** World point to CSS pixels (top-left origin), or null when it's behind the camera or far off screen. */
export function project(m: Float32Array, p: V3, width: number, height: number, out: [number, number] = [0, 0]): [number, number] | null {
  const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
  const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
  const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
  if (w <= 1) return null;
  const nx = x / w, ny = y / w;
  if (Math.abs(nx) > 1.5 || Math.abs(ny) > 1.5) return null;
  out[0] = ((nx + 1) / 2) * width; out[1] = ((1 - ny) / 2) * height;
  return out;
}
