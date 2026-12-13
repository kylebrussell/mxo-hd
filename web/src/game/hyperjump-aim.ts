/**
 * Hyper Jump click-aim (PARITY-GAPS Movement & camera):
 *
 * Mirrors the stock 7.6005 client (`client.dll`):
 *  - Activating Hyper-Jump (`11`) or Hyper-Jump Beta (`566`) from the hotbar or Abilities window enters aiming mode
 *    (`0x6221f407..0x6221f57e`), checking outdoor status (`0x3a0000ed`), combat (`0x3a0000e4`), loaded ability, and
 *    Inner Strength (`20`), then releasing pointer lock and showing a ground target reticle (`0x620a7810`).
 *  - Moving the mouse raycasts from the camera through the pointer into loaded nav polygons (`0x6209f960`), picking
 *    the nearest surface (including outdoor rooftops), validating outdoor-only (`0x3a0000e1`), horizontal range
 *    (`HyperJumpMaxDist = 8000`), and height delta (`HyperJumpMaxHeight = 20000`), and switching between valid
 *    (green) and invalid (red) reticle/arc feedback.
 *  - Left-clicking a valid outdoor spot (`0x62220450` → `0x6221ffe0`) sends `80 c2` to `(x, floor + 95, z)` with the
 *    stock `HyperJumpAimedPeakHeight` (`1000.0`, `0x62b1d76c`) and `flag = 1`, exits aiming mode, and flies the arc.
 *  - Clicking an invalid spot, right-clicking, pressing Escape, re-activating Hyper-Jump, or entering combat exits
 *    aiming mode cleanly (`0x6221c3f0`) without launching.
 */
import { cameraBasis, type Camera } from '../render/math';
import {
  HYPER_AIMED_PEAK, HYPER_JUMP_COST, HYPER_MAX_HEIGHT, HYPER_RANGE,
  arcPosition, type JumpRecord, type NavPoint, type V3,
} from '../input/movement';
import {
  NAV_POLY_STRIDE, NavWorld, POSITION_ABOVE_FLOOR, floorAt, materializePackedPolygon, outside, outsidePacked,
  type NavPolygon, type PackedNavRegions,
} from '../world/nav';

/** Stock `stringtable_client` refusal ids (`client.dll 0x6221f41a..0x622204a1`). */
export const STR_HJ_INSIDE = 0x3a0000ed;
export const STR_HJ_IMPAIRED = 0x3a00006f;
export const STR_HJ_COMBAT = 0x3a0000e4;
export const STR_HJ_DEST_OUTSIDE = 0x3a0000e1;

export type AimInvalidReason = 'none' | 'indoor' | 'range' | 'height';

export interface AimSolution {
  valid: boolean;
  reason?: AimInvalidReason;
  /** World point on the floor plane (y = floorY). */
  floor?: V3;
  /** Server landing position (y = floorY + 95). */
  dest?: V3;
  /** Server nav polygon ids for `80 c2`. */
  nav?: NavPoint;
  horizDist?: number;
  dy?: number;
  peak: number;
  poly?: NavPolygon;
}

/**
 * Unproject a canvas CSS coordinate `(sx, sy)` into a world-space ray matching `perspectiveReversedLH` + `viewLH`
 * (`src/render/math.ts`, left-handed Y-up Z-forward).
 */
export function screenRay(cam: Camera, fovY: number, width: number, height: number, sx: number, sy: number): { origin: V3; dir: V3 } {
  const w = Math.max(1, width), h = Math.max(1, height);
  const ndcX = (sx / w) * 2 - 1;
  const ndcY = 1 - (sy / h) * 2;
  const aspect = w / h;
  const tanHalf = Math.tan(fovY / 2);
  const vx = ndcX * aspect * tanHalf;
  const vy = ndcY * tanHalf;
  const { f, r, u } = cameraBasis(cam);
  const dx = f[0] + r[0] * vx + u[0] * vy;
  const dy = f[1] + r[1] * vx + u[1] * vy;
  const dz = f[2] + r[2] * vx + u[2] * vy;
  const len = Math.hypot(dx, dy, dz) || 1;
  return { origin: [cam.pos[0], cam.pos[1], cam.pos[2]], dir: [dx / len, dy / len, dz / len] };
}

/** Project a world-space point into canvas CSS `(sx, sy, depth)`, or `null` if behind the near plane. */
export function projectPoint(cam: Camera, fovY: number, width: number, height: number, world: V3): [number, number, number] | null {
  const { f, r, u } = cameraBasis(cam);
  const dx = world[0] - cam.pos[0], dy = world[1] - cam.pos[1], dz = world[2] - cam.pos[2];
  const vz = dx * f[0] + dy * f[1] + dz * f[2];
  if (vz <= 10) return null;
  const vx = dx * r[0] + dy * r[1] + dz * r[2];
  const vy = dx * u[0] + dy * u[1] + dz * u[2];
  const w = Math.max(1, width), h = Math.max(1, height);
  const tanHalf = Math.tan(fovY / 2);
  const ndcX = vx / (vz * (w / h) * tanHalf);
  const ndcY = vy / (vz * tanHalf);
  return [(ndcX * 0.5 + 0.5) * w, (0.5 - ndcY * 0.5) * h, vz];
}

const EDGE_SLACK = 2;
const MIN_RAY_T = 10;

/** 2D ray-AABB slab test in X/Z for fast sector rejection. */
function rayHitsBoxXZ(ox: number, oz: number, dx: number, dz: number, minX: number, maxX: number, minZ: number, maxZ: number, maxT: number): boolean {
  let tMin = MIN_RAY_T, tMax = maxT;
  if (Math.abs(dx) < 1e-8) {
    if (ox < minX || ox > maxX) return false;
  } else {
    let t1 = (minX - ox) / dx, t2 = (maxX - ox) / dx;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    tMin = Math.max(tMin, t1); tMax = Math.min(tMax, t2);
    if (tMin > tMax) return false;
  }
  if (Math.abs(dz) < 1e-8) {
    if (oz < minZ || oz > maxZ) return false;
  } else {
    let t1 = (minZ - oz) / dz, t2 = (maxZ - oz) / dz;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    tMin = Math.max(tMin, t1); tMax = Math.min(tMax, t2);
    if (tMin > tMax) return false;
  }
  return tMax >= tMin;
}

/**
 * Raycast against all loaded nav polygons (outdoor + interior), picking the nearest surface hit and validating
 * outdoor-only, horizontal range, and vertical height limits (`client.dll 0x6209f960` / `0x62662e00`).
 */
export function raycastJumpTarget(
  nav: NavWorld,
  origin: V3,
  dir: V3,
  fromFeet: V3,
  opts: { maxDist?: number; maxHeight?: number; peak?: number; maxRayDist?: number } = {},
): AimSolution {
  const maxDist = opts.maxDist ?? HYPER_RANGE;
  const maxHeight = opts.maxHeight ?? HYPER_MAX_HEIGHT;
  const peak = opts.peak ?? HYPER_AIMED_PEAK;
  const maxRayDist = opts.maxRayDist ?? maxDist + 16000;

  let bestT = maxRayDist;
  let bestHit: { sectorIdx: number; region: number; serverRegion: number; polygon: number; indoor: boolean; floor: V3; poly?: NavPolygon; packed?: PackedNavRegions; pi?: number } | null = null;

  for (const sector of nav.sectors) {
    const info = sector.info;
    if (!rayHitsBoxXZ(origin[0], origin[2], dir[0], dir[2], info.min[0] - EDGE_SLACK, info.max[0] + EDGE_SLACK, info.min[2] - EDGE_SLACK, info.max[2] + EDGE_SLACK, bestT)) {
      continue;
    }
    const ox = origin[0] - sector.originX, oy = origin[1], oz = origin[2] - sector.originZ;
    const packed = sector.nav.packed;
    if (packed) {
      const { counts, polyStart, poly } = packed;
      for (let g = 0; g < counts.length; g++) {
        const base = polyStart[g], count = counts[g];
        const indoor = g >= sector.outdoorRegions;
        for (let k = 0; k < count; k++) {
          const pi = base + k;
          const o = pi * NAV_POLY_STRIDE;
          const b = poly[o + 1];
          if (Math.abs(b) < 1e-6) continue;
          const a = poly[o], c = poly[o + 2], d = poly[o + 3];
          const denom = a * dir[0] + b * dir[1] + c * dir[2];
          if (Math.abs(denom) < 1e-6) continue;
          const t = -(a * ox + b * oy + c * oz + d) / denom;
          if (t <= MIN_RAY_T || t >= bestT) continue;
          const lx = ox + dir[0] * t;
          const lz = oz + dir[2] * t;
          if (lx < poly[o + 4] - EDGE_SLACK || lx > poly[o + 6] + EDGE_SLACK || lz < poly[o + 5] - EDGE_SLACK || lz > poly[o + 7] + EDGE_SLACK) continue;
          if (outsidePacked(packed, pi, lx, lz) > EDGE_SLACK) continue;
          const y = -(a * lx + c * lz + d) / b;
          bestT = t;
          bestHit = {
            sectorIdx: info.index,
            region: g,
            serverRegion: indoor ? g + sector.serverShift : g,
            polygon: k,
            indoor,
            floor: [lx + sector.originX, y, lz + sector.originZ],
            packed,
            pi,
          };
        }
      }
      continue;
    }
    const regions = sector.nav.regions;
    for (let g = 0; g < regions.length; g++) {
      const polys = regions[g];
      for (let k = 0; k < polys.length; k++) {
        const p = polys[k];
        if (Math.abs(p.b) < 1e-6) continue;
        const denom = p.a * dir[0] + p.b * dir[1] + p.c * dir[2];
        if (Math.abs(denom) < 1e-6) continue;
        const t = -(p.a * ox + p.b * oy + p.c * oz + p.d) / denom;
        if (t <= MIN_RAY_T || t >= bestT) continue;
        const lx = ox + dir[0] * t;
        const lz = oz + dir[2] * t;
        if (lx < p.minX - EDGE_SLACK || lx > p.maxX + EDGE_SLACK || lz < p.minZ - EDGE_SLACK || lz > p.maxZ + EDGE_SLACK) continue;
        if (outside(p, lx, lz) > EDGE_SLACK) continue;
        const y = floorAt(p, lx, lz);
        const indoor = g >= sector.outdoorRegions;
        bestT = t;
        bestHit = {
          sectorIdx: info.index,
          region: g,
          serverRegion: indoor ? g + sector.serverShift : g,
          polygon: k,
          indoor,
          floor: [lx + sector.originX, y, lz + sector.originZ],
          poly: p,
        };
      }
    }
  }

  if (!bestHit) return { valid: false, reason: 'none', peak };
  const hitPoly = bestHit.poly ?? materializePackedPolygon(bestHit.packed!, bestHit.pi!);
  const dest: V3 = [bestHit.floor[0], bestHit.floor[1] + POSITION_ABOVE_FLOOR, bestHit.floor[2]];
  const horizDist = Math.hypot(dest[0] - fromFeet[0], dest[2] - fromFeet[2]);
  const dy = dest[1] - fromFeet[1];
  const navPt: NavPoint = { sector: bestHit.sectorIdx, region: bestHit.serverRegion, polygon: bestHit.polygon };

  if (bestHit.indoor) return { valid: false, reason: 'indoor', floor: bestHit.floor, dest, nav: navPt, horizDist, dy, peak, poly: hitPoly };
  if (horizDist > maxDist) return { valid: false, reason: 'range', floor: bestHit.floor, dest, nav: navPt, horizDist, dy, peak, poly: hitPoly };
  if (Math.abs(dy) > maxHeight) return { valid: false, reason: 'height', floor: bestHit.floor, dest, nav: navPt, horizDist, dy, peak, poly: hitPoly };
  return { valid: true, floor: bestHit.floor, dest, nav: navPt, horizDist, dy, peak, poly: hitPoly };
}

export interface HyperJumpAimHost {
  /** Element to insert the overlay canvas directly after (e.g. `#plates`, sitting above `#c` and below `#ui`). */
  insertAfter: Element;
  nav: NavWorld;
  camera(): Camera;
  fovY(): number;
  cssSize(): { w: number; h: number };
  feet(): V3 | null;
  inWorld(): boolean;
  flyMode(): boolean;
  inFight(): boolean;
  isIndoors(): boolean;
  busy(): boolean;
  hasAbility(): boolean;
  innerStrength(): number | null;
  str(id: number): string | undefined;
  sys(text: string): void;
  log(text: string): void;
  face?(yaw: number): void;
  jumpTo(dest: V3, nav: NavPoint, peak: number): JumpRecord | string;
}

export interface HyperJumpAim {
  readonly active: boolean;
  readonly solution: AimSolution | null;
  readonly lastResult: JumpRecord | string | null;
  readonly overlay: HTMLCanvasElement;
  begin(): boolean | string;
  toggle(): boolean | string;
  cancel(reason?: string): void;
  aimAt(sx: number, sy: number): AimSolution;
  confirm(sx?: number, sy?: number): JumpRecord | string | null;
  frame(): void;
  dispose(): void;
}

/**
 * Mount the interactive Hyper Jump click-aim mode and its 3D-projected ground reticle + trajectory overlay.
 * Inactive overhead is zero (`display: none`, `frame()` is a no-op until `begin()`).
 */
export function mountHyperJumpAim(h: HyperJumpAimHost): HyperJumpAim {
  const overlay = document.createElement('canvas');
  overlay.className = 'mxo-hj-aim';
  overlay.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;display:none;pointer-events:none;cursor:crosshair;';
  h.insertAfter.insertAdjacentElement('afterend', overlay);

  let active = false;
  let pointer: [number, number] | null = null;
  let solution: AimSolution | null = null;
  let lastResult: JumpRecord | string | null = null;

  const text = (id: number, fallback: string) => h.str(id) ?? fallback;

  const refuse = (msg: string): string => {
    h.sys(msg);
    h.log(`hyper jump aim: ${msg}`);
    lastResult = msg;
    return msg;
  };

  const render = () => {
    if (!active) return;
    const { w, h: height } = h.cssSize();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pw = Math.max(1, Math.round(w * dpr)), ph = Math.max(1, Math.round(height * dpr));
    if (overlay.width !== pw || overlay.height !== ph) { overlay.width = pw; overlay.height = ph; }
    const ctx = overlay.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, height);

    const cam = h.camera(), fov = h.fovY(), feet = h.feet();
    const sol = solution;
    const valid = !!sol?.valid;
    const stroke = valid ? '#3cff7a' : '#ff4d4d';
    const fill = valid ? 'rgba(60, 255, 122, 0.18)' : 'rgba(255, 77, 77, 0.16)';

    // 1. 3D-projected ground landing ring lying on the hit polygon's floor plane
    if (sol?.floor) {
      const [fx, fy, fz] = sol.floor;
      const p = sol.poly;
      const radius = 110; // ~1.1 m landing ring
      const segs = 28;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const wx = fx + Math.cos(a) * radius;
        const wz = fz + Math.sin(a) * radius;
        const wy = p && Math.abs(p.b) > 1e-6 ? fy - (p.a * (wx - fx) + p.c * (wz - fz)) / p.b : fy;
        const pt = projectPoint(cam, fov, w, height, [wx, wy + 6, wz]);
        if (!pt) { started = false; continue; }
        if (!started) { ctx.moveTo(pt[0], pt[1]); started = true; } else ctx.lineTo(pt[0], pt[1]);
      }
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = stroke;
      ctx.stroke();

      // Center dot on landing spot
      const center = projectPoint(cam, fov, w, height, [fx, fy + 8, fz]);
      if (center) {
        ctx.beginPath();
        ctx.arc(center[0], center[1], 4, 0, Math.PI * 2);
        ctx.fillStyle = stroke;
        ctx.fill();
      }
    }

    // 2. 3D-projected parabolic trajectory preview when valid
    if (valid && feet && sol?.dest) {
      const steps = 24;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i <= steps; i++) {
        const pt3 = arcPosition(feet, sol.dest, sol.peak, i / steps);
        const pt2 = projectPoint(cam, fov, w, height, pt3);
        if (!pt2) { started = false; continue; }
        if (!started) { ctx.moveTo(pt2[0], pt2[1]); started = true; } else ctx.lineTo(pt2[0], pt2[1]);
      }
      ctx.save();
      ctx.setLineDash([6, 5]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(60, 255, 122, 0.85)';
      ctx.stroke();
      ctx.restore();
    }

    // 3. Pointer reticle ring (mirrors client.dll valid/invalid aim cursor)
    if (pointer) {
      const [px, py] = pointer;
      ctx.beginPath();
      ctx.arc(px, py, 11, 0, Math.PI * 2);
      ctx.lineWidth = 1.75;
      ctx.strokeStyle = stroke;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(px - 16, py); ctx.lineTo(px - 7, py);
      ctx.moveTo(px + 7, py); ctx.lineTo(px + 16, py);
      ctx.moveTo(px, py - 16); ctx.lineTo(px, py - 7);
      ctx.moveTo(px, py + 7); ctx.lineTo(px, py + 16);
      ctx.stroke();
    }

    // 4. Compact status banner near top-center
    const distM = sol?.horizDist !== undefined ? (sol.horizDist / 100).toFixed(1) : null;
    const status = valid
      ? `Hyper-Jump Aim · ${distM} m · Left-click to jump · Right-click / Esc to cancel`
      : sol?.reason === 'indoor' ? 'Hyper-Jump Aim · Destination must be outside · Right-click / Esc to cancel'
      : sol?.reason === 'range' ? `Hyper-Jump Aim · Out of range (${distM} m / ${(HYPER_RANGE / 100).toFixed(0)} m) · Right-click / Esc to cancel`
      : sol?.reason === 'height' ? 'Hyper-Jump Aim · Height out of range · Right-click / Esc to cancel'
      : 'Hyper-Jump Aim · Point at an outdoor surface · Right-click / Esc to cancel';
    ctx.font = '12px ui-monospace, Consolas, monospace';
    const tw = ctx.measureText(status).width;
    const bx = Math.round((w - tw) / 2 - 12), by = 14, bw = Math.round(tw + 24), bh = 24;
    ctx.fillStyle = 'rgba(8, 16, 12, 0.82)';
    ctx.fillRect(bx, by, bw, bh);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1;
    ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, bh - 1);
    ctx.fillStyle = valid ? '#b8ffd0' : '#ffb8b8';
    ctx.textBaseline = 'middle';
    ctx.fillText(status, bx + 12, by + bh / 2);
  };

  let aimDirty = false;
  let solvedPose = '';
  const poseKey = () => {
    const cam = h.camera();
    const feet = h.feet();
    const p = pointer ?? [NaN, NaN];
    const f = feet ?? [NaN, NaN, NaN];
    return `${p[0]},${p[1]},${cam.pos[0]},${cam.pos[1]},${cam.pos[2]},${cam.yaw},${cam.pitch},${f[0]},${f[1]},${f[2]}`;
  };
  const evaluate = (): AimSolution => {
    const feet = h.feet();
    aimDirty = false;
    solvedPose = poseKey();
    if (!feet || !pointer) {
      solution = { valid: false, reason: 'none', peak: HYPER_AIMED_PEAK };
      return solution;
    }
    const { w, h: height } = h.cssSize();
    const ray = screenRay(h.camera(), h.fovY(), w, height, pointer[0], pointer[1]);
    solution = raycastJumpTarget(h.nav, ray.origin, ray.dir, feet);
    return solution;
  };

  const cancel = (reason = 'cancelled') => {
    if (!active) return;
    active = false;
    solution = null;
    overlay.style.display = 'none';
    overlay.style.pointerEvents = 'none';
    h.log(`hyper jump aim: ${reason}`);
  };

  const begin = (): boolean | string => {
    if (active) { cancel('toggle'); return false; }
    if (!h.inWorld() || h.flyMode() || !h.feet()) return refuse('You cannot hyper-jump right now.');
    if (h.busy()) return refuse('Already jumping.');
    if (h.inFight()) return refuse(text(STR_HJ_COMBAT, 'You cannot jump while in combat.'));
    if (h.isIndoors()) return refuse(text(STR_HJ_INSIDE, 'You cannot hyper-jump while inside a building.'));
    if (!h.hasAbility()) return refuse('Load Hyper-Jump before using it.');
    const is = h.innerStrength();
    if (is != null && is < HYPER_JUMP_COST) return refuse('You do not have enough Inner Strength.');

    if (document.pointerLockElement) document.exitPointerLock?.();
    active = true;
    const { w, h: height } = h.cssSize();
    pointer ??= [w * 0.5, height * 0.6];
    overlay.style.display = 'block';
    overlay.style.pointerEvents = 'auto';
    evaluate();
    render();
    h.log('hyper jump aim: active (left-click outdoor ground to jump, right-click or Esc to cancel)');
    return true;
  };

  const aimAt = (sx: number, sy: number): AimSolution => {
    pointer = [sx, sy];
    const sol = evaluate();
    if (active) render();
    return sol;
  };

  const confirm = (sx?: number, sy?: number): JumpRecord | string | null => {
    if (!active) return null;
    if (sx !== undefined && sy !== undefined) pointer = [sx, sy];
    const sol = evaluate();
    // Matches client.dll 0x62220589: clicking always exits aiming mode.
    cancel(sol.valid ? 'confirm' : `invalid (${sol.reason ?? 'none'})`);
    if (!sol.valid || !sol.dest || !sol.nav) {
      if (sol.reason === 'indoor') h.sys(text(STR_HJ_DEST_OUTSIDE, 'Your hyper-jump destination must be outside.'));
      lastResult = sol.reason ?? 'invalid';
      return lastResult;
    }
    const f = h.feet();
    if (f && h.face) {
      const dx = sol.dest[0] - f[0], dz = sol.dest[2] - f[2];
      if (Math.hypot(dx, dz) > 1) h.face(Math.atan2(dx, dz));
    }
    const res = h.jumpTo(sol.dest, sol.nav, sol.peak);
    lastResult = res;
    return res;
  };

  const onMove = (e: PointerEvent) => {
    const r = overlay.getBoundingClientRect();
    pointer = [e.clientX - r.left, e.clientY - r.top];
    if (!active) return;
    aimDirty = true;
  };
  const onDown = (e: MouseEvent) => {
    if (!active) return;
    if (e.button === 0) {
      e.preventDefault();
      e.stopPropagation();
      const r = overlay.getBoundingClientRect();
      confirm(e.clientX - r.left, e.clientY - r.top);
    }
  };
  const onWindowContext = (e: MouseEvent) => {
    if (!active) return;
    e.preventDefault();
    e.stopPropagation();
    cancel('right-click');
  };
  const onWindowKey = (e: KeyboardEvent) => {
    if (!active) return;
    if (e.code === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      cancel('escape');
    }
  };
  const onWindowMove = (e: MouseEvent) => {
    // Track last cursor position passively so entering aim mode starts right under the cursor.
    if (!document.pointerLockElement) pointer = [e.clientX, e.clientY];
  };

  overlay.addEventListener('pointermove', onMove);
  overlay.addEventListener('mousedown', onDown);
  window.addEventListener('mousemove', onWindowMove, { passive: true });
  window.addEventListener('contextmenu', onWindowContext, true);
  window.addEventListener('keydown', onWindowKey, true);

  return {
    get active() { return active; },
    get solution() { return solution; },
    get lastResult() { return lastResult; },
    overlay,
    begin,
    toggle: () => (active ? (cancel('toggle'), false) : begin()),
    cancel,
    aimAt,
    confirm,
    frame() {
      if (!active) return;
      if (!h.inWorld() || h.flyMode() || h.inFight() || h.isIndoors() || h.busy()) {
        cancel('interrupted');
        return;
      }
      const key = poseKey();
      if (!aimDirty && key === solvedPose) return;
      evaluate();
      render();
    },
    dispose() {
      cancel('dispose');
      overlay.removeEventListener('pointermove', onMove);
      overlay.removeEventListener('mousedown', onDown);
      window.removeEventListener('mousemove', onWindowMove);
      window.removeEventListener('contextmenu', onWindowContext, true);
      window.removeEventListener('keydown', onWindowKey, true);
      overlay.remove();
    },
  };
}
