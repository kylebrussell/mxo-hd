import { UIA_SNAP } from '../formats/uia';

export function snapForPoint(x: number, y: number, sw: number, sh: number): number {
  const hc = x < sw / 3 ? 0 : x > (2 * sw) / 3 ? 2 : 1;
  const vc = y < sh / 3 ? 0 : y > (2 * sh) / 3 ? 2 : 1;
  return [[9, 7, 10], [5, 13, 6], [11, 8, 12]][vc][hc];
}

export function anchorPoint(snap: number, x: number, y: number, sw: number, sh: number) {
  const a = UIA_SNAP[snap] ?? UIA_SNAP[0];
  return { x: a.h === 'r' ? sw - 800 + x : a.h === 'c' ? sw / 2 - 400 + x : x,
    y: a.v === 'b' ? sh - 600 + y : a.v === 'm' ? sh / 2 - 300 + y : y };
}

export function designPoint(snap: number, x: number, y: number, sw: number, sh: number) {
  const origin = anchorPoint(snap, 0, 0, sw, sh);
  return { x: x - origin.x, y: y - origin.y };
}

export interface FrameRect { x: number; y: number; w: number; h: number }

export function snapFrame(rect: FrameRect, peers: FrameRect[], grid: boolean, edges: boolean, gridStep = 12) {
  function axis(start: number, size: number, candidates: number[]) {
    let pos = grid ? Math.round(start / gridStep) * gridStep : start;
    let guide: number | undefined;
    if (edges) {
      let best = 8;
      for (const point of candidates) for (const offset of [0, size]) {
        const d = Math.abs(point - offset - start);
        if (d < best) { best = d; pos = point - offset; guide = point; }
      }
    }
    return { pos, guide };
  }
  const x = axis(rect.x, rect.w, peers.flatMap((r) => [r.x, r.x + r.w]));
  const y = axis(rect.y, rect.h, peers.flatMap((r) => [r.y, r.y + r.h]));
  return { x: x.pos, y: y.pos, guideX: x.guide, guideY: y.guide };
}
