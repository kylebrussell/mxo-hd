import { describe, expect, it } from 'vitest';
import { DEFAULT_RENDER_STYLE, D3DBLEND, colorOpName, parseRsa, renderStyleKey } from '../src/formats/rsa';
import { W } from './synth';

// SYNTHETIC .rsa builder following the layout documented in src/formats/rsa.ts. No game data.
interface SStage { tex?: number; op?: number; a1?: number; a2?: number; aop?: number; uv?: number; addr?: [number, number]; matrix?: number[]; proj?: boolean }
interface SD3D { vs?: boolean; ps?: boolean; skin?: boolean }
interface SPass { stages?: SStage[]; blend?: number; z?: number; cull?: number; tfactor?: number; aref?: number; lit?: boolean; atest?: number; fill?: number; bump?: [boolean, number]; d3d?: SD3D }
interface SStyle { sub?: number; inputs?: [string, number, number, number][]; passes: SPass[]; power?: number }

const shader = (version: number, words = 2) => { const w = new W().u32(version); for (let i = 0; i < words; i++) w.u32(i); return w.u32(0xffff).bytes(); };

function rsaFile(s: SStyle): Uint8Array {
  const body = new W();
  const inputs = s.inputs ?? [['BASE', 7, 0, 0]];
  body.u32(inputs.length + 2);
  for (const [k, m, i, e] of inputs) body.tag(k).u32(m).u32(i).u32(e);
  for (const c of [[1, 1, 1, 1], [1, 1, 1, 1], [0, 0, 0, 0], [0, 0, 0, 0]]) { c.forEach((v) => body.f32(v)); body.u32(0); }
  body.f32(s.power ?? 8);
  body.u32(s.passes.length);
  for (const p of s.passes) {
    for (let i = 0; i < 4; i++) {
      const st = p.stages?.[i] ?? { tex: 0, op: 0, a1: 2, a2: 0, aop: 0, uv: i };
      body.u32(st.tex ?? 1).u32(st.op ?? 3).u32(st.a1 ?? 2).u32(st.a2 ?? 1).u32(st.aop ?? 3).u32(2).u32(1)
        .u32(st.uv ?? 0).u32(st.addr?.[0] ?? 0).u32(st.addr?.[1] ?? 0).u32(2);
      body.u8(st.matrix ? 1 : 0).raw([0xa4, 0x12, 0]);                       // garbage pad bytes, as in real files
      (st.matrix ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]).forEach((v) => body.f32(v));
      body.u8(st.proj ? 1 : 0).raw([0x3a, 0, 0]);
    }
    body.u32(p.blend ?? 0).u32(p.z ?? 0).u32(p.cull ?? 1).u32(p.tfactor ?? 0x80808080).u32(p.aref ?? 128);
    body.u8(p.lit === false ? 0 : 1).raw([0x74, 0x20, 0]);
    body.u32(p.atest ?? 0).u32(p.fill ?? 1);
    body.u8(p.bump?.[0] ? 1 : 0).raw([0, 0, 0]).u32(p.bump?.[1] ?? 1).f32(1).f32(0);
    if (!p.d3d) { body.u8(0); continue; }
    body.u8(1).u8(p.d3d.vs ? 1 : 0).u8(p.d3d.ps ? 1 : 0).u8(p.d3d.skin ? 1 : 0);
    for (let i = 0; i < (s.sub ? 76 : 66); i++) body.u32(0xffffffff);
    if (p.d3d.vs) {
      const vs = shader(0xfffe0101); body.u32(vs.length).raw(vs);
      if (p.d3d.skin) for (let i = 0; i < 3; i++) { const sk = shader(0xfffe0101, 4 + i); body.u32(sk.length).raw(sk); }
      else if (s.sub) for (let i = 0; i < 3; i++) body.u32(0);
    }
    if (p.d3d.ps) { const ps = shader(0xffff0101, 3); body.u32(ps.length).raw(ps); }
  }
  const b = body.bytes();
  const w = new W().u16(5).u16(3).u32(s.sub ?? 0).u32(0).u32(0).u32(0).u32(b.length).u32(1).u32(b.length);
  return w.raw(b).bytes();
}

const one = (p: SPass, extra: Partial<SStyle> = {}) => parseRsa(rsaFile({ passes: [p], ...extra }));
const baseStage: SStage = { tex: 1, op: 3, a1: 2, a2: 1 };

describe('rsa render styles', () => {
  it('parses an opaque, lit, back-culled default style', () => {
    const rs = one({ stages: [baseStage] });
    expect(rs).toMatchObject({ version: 5, blend: 'opaque', cull: 'back', depthWrite: true, depthTest: true, alphaTest: false,
      dynamicLight: true, envMap: false, shaders: false, srcFactor: D3DBLEND.ONE, dstFactor: D3DBLEND.ZERO });
    expect(rs.stages).toHaveLength(1);
    expect(rs.stages[0]).toMatchObject({ source: 'BASE', colorOp: 3, colorArg1: 2, colorArg2: 1, texGen: 'uv', uvSet: 0, uvTransform: null });
    expect(colorOpName(rs.stages[0].colorOp)).toBe('modulate');
    expect(rs.passes[0].stages).toHaveLength(4);
    expect(rs.lighting.specularPower).toBe(8);
  });

  it('classifies alpha test, two-sided cull and the reference value', () => {
    const rs = one({ stages: [baseStage], cull: 0, atest: 4, aref: 128 });
    expect(rs).toMatchObject({ blend: 'alphaTest', cull: 'none', alphaTest: true, alphaFunc: 'greaterEqual', depthWrite: true });
    expect(rs.alphaRef).toBeCloseTo(128 / 255);
  });

  it.each([
    [3, 1, 'alphaBlend', D3DBLEND.SRCALPHA, D3DBLEND.INVSRCALPHA],
    [9, 1, 'additive', D3DBLEND.SRCALPHA, D3DBLEND.ONE],
    [1, 1, 'additive', D3DBLEND.ONE, D3DBLEND.ONE],
    [10, 1, 'multiply', D3DBLEND.DESTCOLOR, D3DBLEND.ZERO],
    [13, 1, 'other', 0, 0],
  ] as const)('maps blend mode %i', (blend, z, cls, src, dst) => {
    const rs = one({ stages: [baseStage], blend, z });
    expect(rs).toMatchObject({ blend: cls, blendMode: blend, srcFactor: src, dstFactor: dst, depthWrite: false, depthTest: true });
  });

  it('maps cull and depth modes', () => {
    expect(one({ cull: 2 }).cull).toBe('front');
    expect(one({ z: 3 })).toMatchObject({ depthTest: false, depthWrite: false, depthCompare: 'always' });
    expect(one({ z: 4, blend: 9 })).toMatchObject({ depthTest: true, depthWrite: false, depthCompare: 'equal' });
    expect(one({ fill: 0 }).wireframe).toBe(true);
    expect(one({ lit: false }).dynamicLight).toBe(false);
  });

  it('finds an env-map stage and names its material key', () => {
    const sphere = [0.5, 0, 0, 0, 0, -0.5, 0, 0, 0, 0, 1, 0, 0.5, 0.5, 0, 1];
    const rs = one({ stages: [baseStage, { tex: 2, op: 7, a1: 0, a2: 2, uv: 6, matrix: sphere }] },
      { inputs: [['BASE', 7, 0, 0], ['SPEC', 7, 1, 0], ['BUMP', 7, 2, 0]], power: 20 });
    expect(rs.envMap).toBe(true);
    expect(rs.envSource).toBe('SPEC');
    expect(rs.stages[1]).toMatchObject({ source: 'SPEC', texGen: 'cameraReflect', colorOp: 7 });
    expect(rs.stages[1].uvTransform![5]).toBe(-0.5);
    expect(colorOpName(7)).toBe('modulateInvAlphaAddColor');
    expect(rs.lighting.specularPower).toBe(20);
  });

  it('names engine-supplied slots and non-texture inputs', () => {
    const rs = one({ stages: [{ tex: 2, op: 3, a1: 3, a2: 2 }, { tex: 0, op: 9, a1: 1, a2: 0 }, { tex: 1, op: 3, a1: 2, a2: 0 }] },
      { inputs: [['BASE', 7, 0, 0], ['LTC1', 1, 0, 0]] });
    expect(rs.stages.map((s) => s.source)).toEqual(['TEX2', null, 'BASE']);
    expect(rs.inputs[1]).toEqual({ key: 'LTC1', mapTo: 1, index: 0, extra: 0 });
    expect(colorOpName(9)).toBe('add');
    expect(colorOpName(5)).toBe('op5');
  });

  it('skips D3D shader blocks of both sub-versions, including skinned VS variants', () => {
    const p0: SPass = { stages: [baseStage], d3d: { vs: true, ps: true } };
    const p1: SPass = { stages: [baseStage], blend: 9, z: 4, d3d: { vs: true, skin: true } };
    const p2: SPass = { stages: [baseStage], blend: 3, z: 1, d3d: { ps: true } };
    for (const sub of [0, 1]) {
      const rs = parseRsa(rsaFile({ sub, passes: [p0, p1, p2, { blend: 10 }] }));
      expect(rs.subVersion).toBe(sub);
      expect(rs.passes.map((p) => p.blendMode)).toEqual([0, 9, 3, 10]);
      expect(rs.shaders).toBe(true);
      expect(rs.passes[0].d3d).toMatchObject({ vertexShader: true, pixelShader: true, skinned: false, vsVersion: 0xfffe0101, psVersion: 0xffff0101 });
      expect(rs.passes[0].d3d!.constants).toHaveLength(sub ? 76 : 66);
      expect(rs.passes[1].d3d).toMatchObject({ skinned: true, pixelShader: false });
      expect(rs.passes[3].d3d).toBeNull();
    }
  });

  it('rejects malformed input', () => {
    const good = rsaFile({ passes: [{ stages: [baseStage] }] });
    expect(() => parseRsa(good.subarray(0, 0x20))).toThrow();
    expect(() => parseRsa(good.subarray(0, good.length - 1))).toThrow(/body size/);
    const ver = good.slice(); ver[0] = 4;
    expect(() => parseRsa(ver)).toThrow(/version/);
    const trailing = new Uint8Array(good.length + 4); trailing.set(good);
    new DataView(trailing.buffer).setUint32(0x14, good.length + 4 - 0x20, true);
    new DataView(trailing.buffer).setUint32(0x1c, good.length + 4 - 0x20, true);
    expect(() => parseRsa(trailing)).toThrow(/trailing/);
    const passes = good.slice(); new DataView(passes.buffer).setUint32(0x20 + 4 + 16 + 84, 0, true);
    expect(() => parseRsa(passes)).toThrow(/pass count/);
    const shaderLen = rsaFile({ passes: [{ d3d: { ps: true } }] });
    const bad = shaderLen.slice(); new DataView(bad.buffer).setUint32(bad.length - 24, 0x7fff0000, true);
    expect(() => parseRsa(bad)).toThrow(/shader/);
  });

  it('packs a stable pipeline key', () => {
    const opaque = renderStyleKey(one({ stages: [baseStage] }));
    expect(opaque & 7).toBe(0);
    expect((opaque >> 3) & 3).toBe(1);
    expect(opaque & (1 << 5)).toBeTruthy();
    expect(opaque & (1 << 9)).toBeTruthy();
    const keys = new Set([
      opaque,
      renderStyleKey(one({ stages: [baseStage], cull: 0, atest: 4 })),
      renderStyleKey(one({ stages: [baseStage], blend: 3, z: 1 })),
      renderStyleKey(one({ stages: [baseStage], blend: 9, z: 1 })),
      renderStyleKey(one({ stages: [baseStage, { tex: 2, op: 7, a1: 0, a2: 2, uv: 6 }] }, { inputs: [['BASE', 7, 0, 0], ['SPEC', 7, 1, 0]] })),
    ]);
    expect(keys.size).toBe(5);
    expect(renderStyleKey(one({ stages: [baseStage] }))).toBe(opaque);
  });

  it('provides an alpha-tested two-sided default', () => {
    expect(DEFAULT_RENDER_STYLE).toMatchObject({ blend: 'alphaTest', cull: 'none', alphaTest: true, depthWrite: true, envMap: false });
    expect(DEFAULT_RENDER_STYLE.alphaRef).toBeCloseTo(0.5, 2);
    expect(DEFAULT_RENDER_STYLE.stages[0].source).toBe('BASE');
    expect(renderStyleKey(DEFAULT_RENDER_STYLE) & 7).toBe(1);
  });
});

// ---------------------------------------------------------------- shared material description (src/render/material.ts)
import { materialFromRenderStyle, styleFromMaterial } from '../src/render/material';
import { traitsFromMaterial } from '../src/character/material';

describe('material description from render styles', () => {
  it('colour-mask + spec (character PCMS-like): roles, env combine, lit', () => {
    const m = materialFromRenderStyle(parseRsa(rsaFile({
      inputs: [['BASE', 7, 0, 0], ['CMAP', 7, 1, 0], ['SPEC', 7, 2, 0]],
      passes: [
        { stages: [{ tex: 1, op: 3 }, { tex: 2, op: 3 }] },
        { stages: [{ tex: 1, op: 3 }, { tex: 3, op: 9, uv: 4 }] },
      ],
    })));
    expect([m.base, m.colorMask, m.env, m.envTexGen, m.envCombine]).toEqual(['BASE', 'CMAP', 'SPEC', 'cameraNormal', 'add']);
    expect([m.lit, m.fullbright, m.passes, m.cull]).toEqual([true, false, 2, 'back']);
    const t = traitsFromMaterial('PCMS', m);
    expect([t.colorMod, t.decal, t.twoSided, t.alphaBlend]).toEqual([true, false, false, false]);
  });
  it('decal on uv set 2 in a second pass, glow stage = fullbright', () => {
    const m = materialFromRenderStyle(parseRsa(rsaFile({
      inputs: [['BASE', 7, 0, 0], ['DECL', 7, 1, 0]],
      passes: [{ stages: [{ tex: 1, op: 3 }] }, { blend: 3, stages: [{ tex: 2, op: 3, uv: 1 }, { tex: 0, op: 7, uv: 1 }] }],
    })));
    expect([m.decal, m.decalUv, m.glow, m.fullbright]).toEqual(['DECL', 1, true, true]);
    expect(traitsFromMaterial('DCFB', m).decalUV2).toBe(true);
  });
  it('alpha-blended two-sided hair, world env map (rs_envmap-like) and unlit styles map to the world StyleDesc', () => {
    const hair = materialFromRenderStyle(parseRsa(rsaFile({ passes: [{ blend: 3, cull: 0, atest: 4, aref: 32 }] })));
    expect([hair.blend, hair.cull, hair.alphaTest, +hair.alphaRef.toFixed(3)]).toEqual(['alphaBlend', 'none', true, 0.125]);
    expect(traitsFromMaterial('ALPH', hair)).toMatchObject({ alphaBlend: true, alphaTest: true, twoSided: true });
    const env = materialFromRenderStyle(parseRsa(rsaFile({
      inputs: [['BASE', 7, 0, 0], ['SPEC', 7, 1, 0]],
      passes: [{ stages: [{ tex: 1, op: 3 }, { tex: 2, op: 7, uv: 6 }] }],
    })));
    expect([env.env, env.envTexGen, env.envCombine, env.glow]).toEqual(['SPEC', 'cameraReflect', 'blendByBaseAlpha', false]);
    expect(styleFromMaterial(env)).toMatchObject({ env: true, fullbright: false, blend: 'opaque' });
    const unlit = materialFromRenderStyle(parseRsa(rsaFile({ passes: [{ lit: false, stages: [{ tex: 1, op: 1 }] }] })));
    expect(styleFromMaterial(unlit).fullbright).toBe(true);
  });
  it('lightmap inputs are listed', () => {
    const m = materialFromRenderStyle(parseRsa(rsaFile({ inputs: [['BASE', 7, 0, 0], ['LMP1', 7, 1, 0], ['LMP2', 7, 2, 0]], passes: [{}] })));
    expect(m.lightmaps).toEqual(['LMP1', 'LMP2']);
  });
});
