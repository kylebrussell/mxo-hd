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

export class Nameplates {
  private els = new Map<number, { plate: HTMLDivElement; name: HTMLSpanElement; meter: HTMLProgressElement }>();
  private reading = readabilityPrefs();
  get maxDistance() { return this.reading.prefs.plates.distance * 100; }
  /** Height above the server position (which is 95 above the floor) where the label sits. */
  lift = 120;

  constructor(private root: HTMLElement) {
    root.classList.add('mxo-nameplates');
    root.style.position = 'fixed';
    root.style.inset = '0';
    root.style.pointerEvents = 'none';
    root.style.overflow = 'hidden';
  }

  remove(id: number) { this.els.get(id)?.plate.remove(); this.els.delete(id); }
  clear() { for (const id of [...this.els.keys()]) this.remove(id); }

  /** Lays out the given plates for this frame; ids not given are removed. Returns how many are on screen. */
  layout(plates: Map<number, Plate>, viewProj: Float32Array, eye: V3, width: number, height: number): number {
    for (const id of [...this.els.keys()]) if (!plates.has(id)) this.remove(id);
    const prefs = this.reading.prefs, distance = this.maxDistance;
    let shown = 0;
    for (const [id, p] of plates) {
      const relation = p.relation ?? 'neutral';
      const npc = p.kind === 'npc' || p.kind === 'vendor' || p.kind === 'vendor-target';
      const s = project(viewProj, [p.pos[0], p.pos[1] + this.lift, p.pos[2]], width, height);
      const d = Math.hypot(p.pos[0] - eye[0], p.pos[1] - eye[1], p.pos[2] - eye[2]);
      if (!s || d > distance || p.occluded || !showPlate(prefs.plates, npc, relation)) {
        const el = this.els.get(id);
        if (el) el.plate.style.display = 'none';
        continue;
      }
      let el = this.els.get(id);
      if (!el) {
        const plate = document.createElement('div');
        const name = document.createElement('span');
        const meter = document.createElement('progress');
        plate.className = 'plate';
        plate.append(name, meter);
        this.root.append(plate);
        el = { plate, name, meter };
        this.els.set(id, el);
      }
      const { plate, name, meter } = el;
      if (name.textContent !== p.text) name.textContent = p.text;
      if (plate.dataset.kind !== p.kind) plate.dataset.kind = p.kind;
      if (plate.dataset.relation !== relation) plate.dataset.relation = relation;
      meter.hidden = !prefs.plates.health || !p.maxHealth || p.health === undefined;
      if (!meter.hidden && p.maxHealth !== undefined && p.health !== undefined) {
        meter.max = p.maxHealth;
        meter.value = p.health;
        meter.setAttribute('aria-label', `${p.text} health: ${p.health} of ${p.maxHealth}`);
      }
      plate.style.fontSize = 12 * prefs.textScale + 'px';
      plate.style.color = prefs.safePalette ? readableColor(relation, p.levelDifference) : '';
      plate.style.display = '';
      plate.style.transform = `translate(${s[0].toFixed(1)}px, ${s[1].toFixed(1)}px) translate(-50%, -100%)`;
      plate.style.opacity = String(Math.max(0.35, 1 - d / distance));
      shown++;
    }
    return shown;
  }
}

/** World point to CSS pixels (top-left origin), or null when it's behind the camera or far off screen. */
export function project(m: Float32Array, p: V3, width: number, height: number): [number, number] | null {
  const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
  const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
  const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
  if (w <= 1) return null;
  const nx = x / w, ny = y / w;
  if (Math.abs(nx) > 1.5 || Math.abs(ny) > 1.5) return null;
  return [((nx + 1) / 2) * width, ((1 - ny) / 2) * height];
}
