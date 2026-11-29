/**
 * [world8] Surface detail: prop shadow decals into the exterior bundles, the bump-env material description, the V8U8
 * bump texture upload, the uber-shader variants and the new settings. SYNTHETIC data only.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_RENDER_STYLE, type RenderStyle, type RsStage } from '../src/formats/rsa';
import { materialFromRenderStyle, styleFromMaterial } from '../src/render/material';
import { DECAL_STYLE, Groups, addShadowDecals, bundleTextures } from '../src/world/sector-build';
import { bumpTexture, decodeTexture } from '../src/world/texture-decode';
import { pipelineKey, worldShader } from '../src/render/renderer';
import { LAYOUT_PNT, LAYOUT_PNTL, type SectorBundle } from '../src/world/bundle';
import { SHADOW_TEXTURE_BY_KIND } from '../src/formats/lighting';
import { PRESETS, PRESET_NAMES, defaultSettings, matchPreset, sanitize } from '../src/render/settings';
import { sidFile, txaFile } from './synth';

const I34 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
const translate = (x: number, y: number, z: number) => new Float32Array([1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z]);

describe('prop shadow decals in the exterior bundle', () => {
  it('adds one decal batch per shadow texture, nested props through their prefab matrix', () => {
    const sid = sidFile(
      [{ rid: 0x01000001, pivot: [0, 0, 0], rot: 0, tokens: ['~05x'], props: [{ rid: 0x0c000002, pos: [5, 0, 6], tris: 1 }] }],
      [{ rid: 0x0c000003, pos: [100, 10, 200], tris: 2 }, { rid: 0x0c000004, pos: [1, 2, 3] }],
    );
    const groups = new Groups();
    const n = addShadowDecals(groups, sid, [translate(1000, 0, 2000)], I34);
    expect(n).toBe(2);
    // synth.ts writes kind 2 for both: one group (same texture and style), two items
    const gs = [...groups.map.values()];
    expect(gs).toHaveLength(1);
    expect(gs[0].texture).toBe(SHADOW_TEXTURE_BY_KIND[2]);
    expect(gs[0].style).toBe(DECAL_STYLE);
    expect(gs[0].items.map((i) => i.matrix[3])).toEqual(expect.arrayContaining([1000, 0]));
    expect(gs[0].items.map((i) => i.mesh.triangleCount).sort()).toEqual([1, 2]);
  });

  it('adds nothing for unreadable shadow data or a missing prefab matrix', () => {
    const groups = new Groups();
    expect(addShadowDecals(groups, new Uint8Array(8), [], I34)).toBe(0);
    const sid = sidFile([{ rid: 1, pivot: [0, 0, 0], rot: 0, tokens: [], props: [{ rid: 2, pos: [0, 0, 0], tris: 1 }] }], []);
    expect(addShadowDecals(groups, sid, [], I34)).toBe(0);
    expect(groups.map.size).toBe(0);
  });

  it('the decal style is blended, unlit, depth-tested without depth writes, and its own pipeline', () => {
    expect(DECAL_STYLE).toMatchObject({ blend: 'alphaBlend', depthWrite: false, depthTest: true, decal: true, fullbright: true, cull: 'none' });
    const code = worldShader(LAYOUT_PNT, DECAL_STYLE);
    expect(code).toContain('f.shadow.a');
    expect(code).not.toContain('lightTerm(f.ambient'); // unlit: no sun or ambient term
    expect(pipelineKey(LAYOUT_PNT, DECAL_STYLE)).not.toBe(pipelineKey(LAYOUT_PNT, { ...DECAL_STYLE, decal: false }));
  });
});

function bumpEnvStyle(): RenderStyle {
  const stage = (over: Partial<RsStage>): RsStage => ({ ...DEFAULT_RENDER_STYLE.passes[0].stages[0], ...over });
  // rs_interior_bumpenvmap_base: stage 0 BUMP modulate, stages 1-3 disabled in fixed function (the ps_1_1 reads them)
  const stages = [
    stage({ textureParam: 1, source: 'BUMP', colorOp: 3 }),
    stage({ textureParam: 2, source: 'SPEC', colorOp: 0, uvSource: 6, texGen: 'cameraReflect' }),
    stage({ textureParam: 3, source: 'LMP1', colorOp: 0, uvSource: 1, uvSet: 1 }),
    stage({ textureParam: 4, source: 'BASE', colorOp: 0 }),
  ];
  const pass = { ...DEFAULT_RENDER_STYLE.passes[0], stages, alphaTestMode: 0, cullMode: 1, bumpEnvMap: true, bumpEnvMapStage: 1, bumpScale: 1 };
  return { ...DEFAULT_RENDER_STYLE, stages, passes: [pass], alphaTest: false, shaders: true };
}

describe('bump-env materials', () => {
  it('reads the bump, env and base keys from every stage of a useBumpEnvMap pass', () => {
    const m = materialFromRenderStyle(bumpEnvStyle());
    expect(m.bumpEnv).toEqual({ bump: 'BUMP', env: 'SPEC', base: 'BASE', texGen: 'cameraReflect', scale: 1 });
    expect(styleFromMaterial(m).bumpEnv).toBe(true);
    expect(materialFromRenderStyle(DEFAULT_RENDER_STYLE).bumpEnv).toBeNull();
    expect(styleFromMaterial(materialFromRenderStyle(DEFAULT_RENDER_STYLE)).bumpEnv).toBeUndefined();
  });

  it('the uber-shader adds the bump-perturbed env by base alpha, switched by Frame.surface', () => {
    const s = styleFromMaterial(materialFromRenderStyle(bumpEnvStyle()));
    const code = worldShader(LAYOUT_PNTL, s);
    expect(code).toContain('bumpTex');
    expect(code).toContain('be * c.a * f.surface.x');
    expect(worldShader(LAYOUT_PNTL, { ...s, bumpEnv: false })).not.toContain('be * c.a');
    expect(pipelineKey(LAYOUT_PNTL, s)).not.toBe(pipelineKey(LAYOUT_PNTL, { ...s, bumpEnv: false }));
  });

  it('bundle textures include the bump texture', () => {
    const b = { batches: [{ texture: 1, env: 2, bump: 3, lightmap: '' }, { texture: 1, env: 0, lightmap: 'x' }] } as unknown as SectorBundle;
    expect(bundleTextures(b)).toEqual({ textures: [1, 2, 3], lightmaps: ['x'] });
  });
});

describe('V8U8 bump textures (txa format 15)', () => {
  it('uploads du/dv as rg8unorm with a +128 bias, every mip', () => {
    const bytes = txaFile(15, 4, 4, 3, 0);
    // first texel du = -2, dv = +5
    bytes[0x26] = 0xfe; bytes[0x27] = 0x05;
    const t = decodeTexture(0x54000099, bytes, true, null)!;
    expect(t.format).toBe('rg8unorm');
    expect(t.mips.map((m) => [m.width, m.height, m.bytesPerRow, m.data.length])).toEqual([[4, 4, 8, 32], [2, 2, 4, 8], [1, 1, 2, 2]]);
    expect([t.mips[0].data[0], t.mips[0].data[1], t.mips[0].data[2]]).toEqual([126, 133, 130]); // the third byte is the fill (2) + 128
    expect(t.bytes).toBe(42);
  });

  it('decodes zero du/dv to the shader neutral 128', () => {
    const t = bumpTexture('k', { width: 1, height: 1, data: new Uint8Array([0, 0]), mips: [{ offset: 0, size: 2, width: 1, height: 1 }] });
    expect([...t.mips[0].data]).toEqual([128, 128]);
  });
});

describe('surface settings', () => {
  it('are on in every preset, Classic included (the original drew them)', () => {
    for (const p of PRESET_NAMES) expect(PRESETS[p]).toMatchObject({ shadowDecals: true, bumpMaps: true, props: true });
  });

  it('old saved settings without them come back on; bad values are repaired; a change leaves the preset', () => {
    const s = sanitize({ renderScale: 1 });
    expect(s).toMatchObject({ shadowDecals: true, bumpMaps: true, props: true });
    expect(sanitize({ shadowDecals: 'no', props: 0 })).toMatchObject({ shadowDecals: true, props: true });
    const c = defaultSettings('classic');
    expect(matchPreset(c)).toBe('classic');
    expect(matchPreset({ ...c, shadowDecals: false })).toBe('custom');
  });
});
