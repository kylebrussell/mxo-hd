/**
 * Nameplates: a DOM overlay of labels projected from world positions with the renderer's view-projection
 * (reversed-Z, so clip w is the view depth). Labels behind the camera, beyond `maxDistance` or marked occluded (the
 * caller's depth test, src/game/occlusion.ts) are hidden.
 */
export type V3 = [number, number, number];

/** occluded: hidden behind the world (src/game/occlusion.ts). */
export interface Plate { text: string; kind: string; pos: V3; occluded?: boolean }

export class Nameplates {
  private els = new Map<number, HTMLDivElement>();
  maxDistance = 6000;
  /** Height above the server position (which is 95 above the floor) where the label sits. */
  lift = 120;

  constructor(private root: HTMLElement) {
    root.style.position = 'fixed';
    root.style.inset = '0';
    root.style.pointerEvents = 'none';
    root.style.overflow = 'hidden';
  }

  remove(id: number) { this.els.get(id)?.remove(); this.els.delete(id); }
  clear() { for (const id of [...this.els.keys()]) this.remove(id); }

  /** Lays out the given plates for this frame; ids not given are removed. Returns how many are on screen. */
  layout(plates: Map<number, Plate>, viewProj: Float32Array, eye: V3, width: number, height: number): number {
    for (const id of [...this.els.keys()]) if (!plates.has(id)) this.remove(id);
    let shown = 0;
    for (const [id, p] of plates) {
      let el = this.els.get(id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'plate';
        this.root.append(el);
        this.els.set(id, el);
      }
      if (el.textContent !== p.text) el.textContent = p.text;
      if (el.dataset.kind !== p.kind) el.dataset.kind = p.kind;
      const s = project(viewProj, [p.pos[0], p.pos[1] + this.lift, p.pos[2]], width, height);
      const d = Math.hypot(p.pos[0] - eye[0], p.pos[1] - eye[1], p.pos[2] - eye[2]);
      if (!s || d > this.maxDistance || p.occluded) { el.style.display = 'none'; continue; }
      el.style.display = '';
      el.style.transform = `translate(${s[0].toFixed(1)}px, ${s[1].toFixed(1)}px) translate(-50%, -100%)`;
      el.style.opacity = String(Math.max(0.35, 1 - d / this.maxDistance));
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
