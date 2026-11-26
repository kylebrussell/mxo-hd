/**
 * One material description for every renderer (world uber-shader, skinned characters), derived from the decoded
 * .rsa render style (src/formats/rsa.ts) instead of guessed from file or token names.
 *
 *   material token (.mla) -> REND render-style rid -> parseRsa -> materialFromRenderStyle -> MaterialDesc
 *
 * What it captures (all from the passes / stages of the style):
 *   - pipeline state: blend class + D3D factors, cull, depth test/write, alpha test + reference
 *   - lighting: lit (dynamic light) vs fullbright (unlit, texture-only stage 0, or a "glow" stage that adds a texture
 *     by its own alpha, colour op 7 on a non-reflection stage)
 *   - which material texture each role samples, from the stages' texture inputs (RSDB keys): base (BASE), colour mask
 *     (CMAP: CMC1/CMC3 tint where the mask is set), decal (DECL, + DCL2) and its uv set, env/spec (a stage with a
 *     camera/world normal or reflection texgen: SPEC in practice) and how it combines (added, or blended by the base
 *     alpha), bump (BUMP), lightmaps (LMP1..3, interiors)
 * Measured on the install (tools/probe-rsa.ts, tools/probe-charmat.ts): all 155 styles decode; the 60 character
 * materials and all 9,115 world materials resolve to one of them.
 */
import type { BlendClass, Cull, RenderStyle, RsStage, TexGen } from '../formats/rsa';
import { DEFAULT_RENDER_STYLE, activeStages } from '../formats/rsa';
import type { StyleDesc } from '../world/bundle';

export type EnvCombine = 'add' | 'blendByBaseAlpha' | 'modulate';

export interface MaterialDesc {
  blend: BlendClass;
  /** D3DBLEND factors of pass 0 (0 = blend class default). */
  src: number;
  dst: number;
  cull: Cull;
  depthWrite: boolean;
  depthTest: boolean;
  alphaTest: boolean;
  alphaRef: number;
  lit: boolean;
  /** Unlit: no dynamic light, a texture-only first stage, or a glow stage. */
  fullbright: boolean;
  /** Stage 0 selects the texture (ignores lighting). */
  selectBase: boolean;
  /** A stage adds a texture by its own alpha, unlit (colour op 7 on a non-reflection stage). */
  glow: boolean;
  /** Material texture keys by role ('' = not sampled). */
  base: string;
  colorMask: string;
  decal: string;
  decal2: string;
  /** uv set the decal stage reads (0 or 1). */
  decalUv: number;
  env: string;
  envTexGen: TexGen | null;
  envCombine: EnvCombine | null;
  bump: string;
  /**
   * [world8] A pass with useBumpEnvMap (texbem): the env stage's texture (`env`, by RSDB key) is looked up with its
   * texgen perturbed by the bump stage's du/dv texture (`bump`) times `scale`, and added masked by the base alpha
   * (the ps_1_1 of rs_interior_bumpenvmap_base: tex t0; texbem t1, t0; ...; mad r0, t1, t3.a, r1). The fixed-function
   * stages of that style are disabled after stage 0, so these are read from every stage of the pass, not only the
   * active ones. null when no pass sets it.
   */
  bumpEnv: { bump: string; env: string; base: string; texGen: TexGen; scale: number } | null;
  lightmaps: string[];
  passes: number;
  shaders: boolean;
}

const ENV_GEN = new Set<TexGen>(['cameraNormal', 'cameraReflect', 'worldNormal', 'worldReflect']);
const OP_SELECT1 = 1, OP_SELECT2 = 2, OP_MODULATE = 3, OP_ADD = 9, OP_BLEND_ALPHA = 7;

export function materialFromRenderStyle(rs: RenderStyle): MaterialDesc {
  const all: { s: RsStage; pass: number }[] = [];
  rs.passes.forEach((p, pass) => { for (const s of activeStages(p)) all.push({ s, pass }); });
  const key = (pred: (s: RsStage) => boolean) => all.find(({ s }) => s.source && pred(s))?.s;
  const base = key((s) => s.source === 'BASE' && !ENV_GEN.has(s.texGen));
  const cmap = key((s) => s.source === 'CMAP');
  const decal = key((s) => s.source === 'DECL');
  const decal2 = key((s) => s.source === 'DCL2');
  const env = key((s) => ENV_GEN.has(s.texGen));
  const bump = key((s) => s.source === 'BUMP');
  let bumpEnv: MaterialDesc['bumpEnv'] = null;
  for (const p of rs.passes) {
    if (!p.bumpEnvMap) continue;
    const b = p.stages.find((s) => s.source === 'BUMP');
    const e = p.stages[p.bumpEnvMapStage] ?? p.stages.find((s) => s.source && ENV_GEN.has(s.texGen));
    const bs = p.stages.find((s) => s.source === 'BASE' && !ENV_GEN.has(s.texGen));
    if (b && e?.source) { bumpEnv = { bump: b.source!, env: e.source, base: bs?.source ?? '', texGen: e.texGen, scale: p.bumpScale || 1 }; break; }
  }
  const op0 = rs.stages[0]?.colorOp;
  // Colour op 7 (arg1 + (1 - arg1.alpha) * arg2) on a non-reflection stage adds that texture unlit where its
  // alpha says so: the "fullbright" / glow styles (FULB, DCFB, SKDF, rs_fullbright_*).
  const glow = all.some(({ s }) => s.colorOp === OP_BLEND_ALPHA && !ENV_GEN.has(s.texGen));
  let envCombine: EnvCombine | null = null;
  if (env) envCombine = env.colorOp === OP_ADD ? 'add' : env.colorOp === OP_BLEND_ALPHA ? 'blendByBaseAlpha' : env.colorOp === OP_MODULATE ? 'modulate' : 'add';
  return {
    blend: rs.blend === 'other' ? 'alphaBlend' : rs.blend,
    src: rs.srcFactor, dst: rs.dstFactor, cull: rs.cull,
    depthWrite: rs.depthWrite, depthTest: rs.depthTest,
    alphaTest: rs.alphaTest, alphaRef: rs.alphaTest ? rs.alphaRef : 0,
    lit: rs.dynamicLight,
    fullbright: !rs.dynamicLight || op0 === OP_SELECT1 || op0 === OP_SELECT2 || glow,
    selectBase: op0 === OP_SELECT1 || op0 === OP_SELECT2, glow,
    base: base?.source ?? '', colorMask: cmap?.source ?? '', decal: decal?.source ?? '', decal2: decal2?.source ?? '',
    decalUv: decal?.uvSet ?? 0,
    env: env?.source ?? '', envTexGen: env?.texGen ?? null, envCombine,
    bump: bump?.source ?? '', bumpEnv,
    lightmaps: rs.inputs.filter((i) => /^LMP\d$/.test(i.key)).map((i) => i.key),
    passes: rs.passes.length, shaders: rs.shaders,
  };
}

export const DEFAULT_MATERIAL: MaterialDesc = materialFromRenderStyle(DEFAULT_RENDER_STYLE);

/** The compact form the world bundles carry (bundle.ts StyleDesc) for the uber-shader. */
export function styleFromMaterial(m: MaterialDesc): StyleDesc {
  return {
    blend: m.blend, src: m.src, dst: m.dst, cull: m.cull, depthWrite: m.depthWrite, depthTest: m.depthTest,
    alphaTest: m.alphaTest, alphaRef: m.alphaRef,
    // The world uber-shader implements the base-alpha-masked reflection (rs_envmap and kin).
    env: !!m.env && m.envCombine !== 'modulate',
    // Glow stages are approximated as lit in the world shader; unlit and texture-only styles draw fullbright.
    fullbright: !m.lit || m.selectBase,
    // [world8] the bump-perturbed env reflection (drawn by the world uber-shader when settings.bumpMaps)
    ...(m.bumpEnv ? { bumpEnv: true } : {}),
    // [lod] the far atlas's window-glow mask
    ...(m.glow ? { glow: true } : {}),
  };
}
