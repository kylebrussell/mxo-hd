import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { FxEffect, FxKey, FxProp } from '../src/formats/fxb';
import { FX_PACKED_RID, fxRecordBytes, parseFxPack, parseFxRecord } from '../src/formats/fxb';
import { parseUia, type UiaWidget } from '../src/formats/uia';
import {
  PORTRAIT_FRAME,
  STATUS_INITIAL_SPIN,
  frameModel,
  portraitCamera,
  statusCamera,
} from '../src/game/character-preview';
import { cameraBasis } from '../src/render/math';
import {
  CUIFX_DESIGN_HEIGHT,
  STATUS_BASE_FX_WIDGETS,
  cuifxCanvasBox,
  cuifxDesignSize,
  evalCuifxLayers,
  prepareUiFx,
} from '../src/ui/parity/status-fx';
import { AssetStore } from '../src/assets';
import { NodeFS } from '../tools/nodefs';

function f32Prop(...vals: number[]): FxProp {
  const b = new Uint8Array(vals.length * 4);
  const v = new DataView(b.buffer);
  vals.forEach((x, i) => v.setFloat32(i * 4, x, true));
  return { kind: 1, bytes: b };
}

function u32Prop(n: number): FxProp {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, true);
  return { kind: 1, bytes: b };
}

function linearProp(keys: [number, ...number[]][]): FxProp {
  const width = keys[0].length - 1;
  const per = 4 + 4 * width;
  const b = new Uint8Array(2 + keys.length * per);
  const v = new DataView(b.buffer);
  v.setUint16(0, keys.length, true);
  keys.forEach((k, i) => {
    const at = 2 + i * per;
    v.setFloat32(at, k[0], true);
    for (let j = 0; j < width; j++) v.setFloat32(at + 4 + 4 * j, k[j + 1], true);
  });
  return { kind: 3, bytes: b };
}

function framesProp(rids: number[]): FxProp {
  const b = new Uint8Array(2 + 8 * rids.length);
  const v = new DataView(b.buffer);
  v.setUint16(0, rids.length, true);
  rids.forEach((rid, i) => {
    v.setUint32(2 + 8 * i, rid >>> 0, true);
    v.setFloat32(6 + 8 * i, 1, true);
  });
  return { kind: 1, bytes: b };
}

function mkKey(partial: Pick<FxKey, 'index' | 'type' | 'typeName' | 'start' | 'end' | 'props'>): FxKey {
  return { version: 1, startNorm: 0, lengthNorm: 1, raw: new Uint8Array(0), ...partial };
}

function collectWidgets(roots: UiaWidget[]): UiaWidget[] {
  const out: UiaWidget[] = [];
  const walk = (ws: UiaWidget[]) => { for (const w of ws) { out.push(w); walk(w.children); } };
  walk(roots);
  return out;
}

describe('PARITY-GAPS #21: Status_Base CUIFX projection and evaluation', () => {
  it('projects CUIFX world sizes using client.dll 0x62441120 (600 / fxScale)', () => {
    expect(CUIFX_DESIGN_HEIGHT).toBe(600);
    // CUIFX-0 brain: 128x128 @ scale 900 -> 85.33px
    expect(cuifxDesignSize(128, 128, 900).w).toBeCloseTo(85.333, 2);
    // CUIFX-3 counters: 32x256 @ scale 800 -> 24x192px (fits inside 31x199 widget)
    expect(cuifxDesignSize(32, 256, 800)).toEqual({ w: 24, h: 192 });
    // CUIFX-4 DNA: 32x128 @ scale 550 -> 34.9x139.6px (fits inside 38x142 widget)
    const dna = cuifxDesignSize(32, 128, 550);
    expect(dna.w).toBeCloseTo(34.91, 2);
    expect(dna.h).toBeCloseTo(139.64, 2);
    // CUIFX-2 concentric target rings: 12x12 @ scale 30 -> 240x240px across 271x271 backdrop
    expect(cuifxDesignSize(12, 12, 30)).toEqual({ w: 240, h: 240 });
    // CUIFX-8 circle: 10x10 @ scale 50 -> 120x120px
    expect(cuifxDesignSize(10, 10, 50)).toEqual({ w: 120, h: 120 });
  });

  it('centres overflowing and rotating CUIFX canvases on the widget without clipping corners', () => {
    const flat = cuifxCanvasBox({ w: 31, h: 199 }, 24, 192, false);
    expect(flat).toEqual({ left: 0, top: 0, width: 31, height: 199 });

    const ring = cuifxCanvasBox({ w: 64, h: 64 }, 240, 240, true);
    expect(ring.width).toBeGreaterThanOrEqual(Math.ceil(Math.hypot(240, 240)));
    expect(ring.height).toBe(ring.width);
    expect(ring.left).toBe(Math.round((64 - ring.width) / 2));
    expect(ring.top).toBe(Math.round((64 - ring.height) / 2));
  });

  it('cycles multi-frame Anim_Sprite textures continuously across duration wraps and evaluates p11 V-scroll', () => {
    const fx: FxEffect = {
      id: 0x28000782,
      name: 'brain_and_scroll',
      duration: 1,
      flags: 0, unknown: { f10: 0, i14: 0, i18: 0, u1c: 0, extents: [0, 0, 0] }, events: [],
      links: [],
      keys: [
        mkKey({
          index: 0, type: 11, typeName: 'Anim_Sprite', start: 0, end: 1,
          props: [
            u32Prop(1), u32Prop(0x2200006a), u32Prop(0), f32Prop(0, 0, 1),
            f32Prop(128), f32Prop(128), f32Prop(0.5, 1, 1, 1), f32Prop(0),
            f32Prop(2), framesProp([0x10, 0x11, 0x12, 0x13, 0x14]),
            f32Prop(0), linearProp([[0, 0], [1, 2]]),
          ],
        }),
      ],
    };
    const parsed = prepareUiFx(fx, 900);
    expect(parsed.blend).toBe('add');
    const at0 = evalCuifxLayers(parsed, 900, 0.1)[0];
    const at1 = evalCuifxLayers(parsed, 900, 1.25)[0];
    const at2 = evalCuifxLayers(parsed, 900, 2.1)[0];
    expect(at0.tex).toBe(0x10);
    // At 1.25s, elapsed*fps = 2.5 -> frame 2 (does not reset to 0 when duration=1 wraps)
    expect(at1.tex).toBe(0x12);
    expect(at2.tex).toBe(0x14);
    // At 1.25s, looped t = 0.25 -> linear V-scroll 0..2 = 0.5
    expect(at1.vScroll).toBeCloseTo(0.5, 4);
    expect(at0.color).toEqual([1, 1, 1, 0.5]);
  });

  it('evaluates Sprite alpha fades, black/grey RGB tint, and rotation tracks', () => {
    const fx: FxEffect = {
      id: 0x2800069f,
      name: 'rings',
      duration: 10,
      flags: 0, unknown: { f10: 0, i14: 0, i18: 0, u1c: 0, extents: [0, 0, 0] }, events: [],
      links: [],
      keys: [
        mkKey({
          index: 0, type: 2, typeName: 'Sprite', start: 0, end: 5,
          props: [
            u32Prop(1), u32Prop(0x2200014a), u32Prop(0x9c0001b8), u32Prop(0), u32Prop(0), u32Prop(0), u32Prop(0),
            f32Prop(0, 0, 1), f32Prop(12), f32Prop(12),
            linearProp([[0, 0, 0, 0, 0], [0.5, 0.1, 0, 0, 0], [1, 0, 0, 0, 0]]),
            linearProp([[0, 0], [1, Math.PI]]),
          ],
        }),
      ],
    };
    const parsed = prepareUiFx(fx, 30);
    expect(parsed.blend).toBe('alpha');
    expect(parsed.rotates).toBe(true);
    // At t = 0 alpha is 0 -> culled; at t = 2.5 (u = 0.5) alpha = 0.1, RGB = black, rot = pi/2; at t = 6 key inactive
    expect(evalCuifxLayers(parsed, 30, 0)).toHaveLength(0);
    const mid = evalCuifxLayers(parsed, 30, 2.5);
    expect(mid).toHaveLength(1);
    expect(mid[0].w).toBeCloseTo(240, 2);
    expect(mid[0].color[0]).toBe(0);
    expect(mid[0].color[3]).toBeCloseTo(0.1, 4);
    expect(mid[0].rotation).toBeCloseTo(Math.PI / 2, 4);
    expect(evalCuifxLayers(parsed, 30, 6)).toHaveLength(0);
  });
});

describe('PARITY-GAPS #21: Status character preview camera', () => {
  it('orbits Status camera around the full-body centre while keeping Portrait unchanged', () => {
    const min = [-30, 0, -25], max = [30, 180, 25];
    const base = frameModel(min, max, 192 / 258);
    const st = statusCamera(min, max, 192 / 258, STATUS_INITIAL_SPIN);
    // Same orbit radius and vertical centre as frameModel
    expect(Math.hypot(st.pos[0], st.pos[2])).toBeCloseTo(-base.pos[2], 3);
    expect(st.pos[1]).toBeCloseTo(base.pos[1], 3);
    // Camera forward vector points directly at (0, y, 0)
    const { f } = cameraBasis(st);
    const toOrigin = [-st.pos[0], 0, -st.pos[2]];
    const len = Math.hypot(toOrigin[0], toOrigin[2]);
    expect(f[0]).toBeCloseTo(toOrigin[0] / len, 5);
    expect(f[2]).toBeCloseTo(toOrigin[2] / len, 5);
    // Portrait camera and frame constants are untouched
    expect(portraitCamera().pos[1]).toBe(167);
    expect(PORTRAIT_FRAME.background).toEqual([48, 80, 144]);
  });
});

function readInstallPath(): string | null {
  try {
    const env = readFileSync(resolve(process.cwd(), '.env.local'), 'utf8');
    const m = env.match(/^MXO_INSTALL=(.+)$/m);
    const p = m?.[1]?.trim();
    return p && existsSync(p) ? p : null;
  } catch {
    return null;
  }
}

const installPath = readInstallPath();
describe.skipIf(!installPath)('PARITY-GAPS #21: Status_Base.uia install assets', () => {
  it('resolves all 8 Status_Base.uia CUIFX widgets in fx_packed.fxb with expected blends and textures', async () => {
    const fs = new NodeFS(installPath!);
    const store = await AssetStore.open(fs);
    const uia = parseUia(await store.read(0xb2001649));
    const fxWidgets = collectWidgets(uia.roots).filter((w) => w.classId === 18 && w.fxRid > 0);
    expect(fxWidgets.map((w) => w.name).sort()).toEqual([...STATUS_BASE_FX_WIDGETS].sort());

    const packBytes = await store.read(FX_PACKED_RID);
    const pack = parseFxPack(packBytes);
    for (const w of fxWidgets) {
      const rec = fxRecordBytes(pack, packBytes, w.fxRid);
      expect(rec, `${w.name} fx 0x${w.fxRid.toString(16)}`).toBeTruthy();
      const fx = parseFxRecord(rec!, w.fxRid, pack.names.get(w.fxRid));
      const parsed = prepareUiFx(fx, w.fxScale);
      expect(parsed.plan.textures.length).toBeGreaterThan(0);
      for (const tex of parsed.plan.textures) expect(store.has(tex), `${w.name} tex 0x${tex.toString(16)}`).toBe(true);
      const wantBlend = ['CUIFX-0', 'CUIFX-3', 'CUIFX-4'].includes(w.name) ? 'add' : 'alpha';
      expect(parsed.blend, w.name).toBe(wantBlend);
      // Sample at t = 2s (all 8 effects have visible keys live at t = 2s)
      const layers = evalCuifxLayers(parsed, w.fxScale, 2.0);
      expect(layers.length, `${w.name} at t=2s`).toBeGreaterThan(0);
    }
  });
});
