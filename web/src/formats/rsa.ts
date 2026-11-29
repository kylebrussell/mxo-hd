import { Reader } from './bin';

/**
 * .rsa render style: a serialized LithTech `CD3DRenderStyle` (libltgraphics/ltrenderstyle.h, d3d_renderstyle.cpp;
 * the strings are in autodetect_settings.exe) with an MxO header and an "inputs" table in front. Not a chunk file.
 * Little-endian; bools are 1 byte, and inside structs they are padded to 4 (pad bytes are uninitialised garbage).
 * All 155 render styles of the 7.6005 install (136 named in rezmap.lta, 19 more found via materials / rezmap type)
 * parse to exactly their last byte (tools/probe-rsa.ts).
 *
 *   0x00 u16 version = 5, u16 3                                             [certain: constant in every file]
 *   0x04 u32 sub-version 0 | 1 (1 = larger D3D block, see below)            [certain: structural]
 *   0x08 12 bytes 0
 *   0x14 u32 body size (= file size - 0x20), 0x18 u32 1, 0x1c u32 body size [certain]
 *   0x20 u32 inputCount + 2, then inputCount x 16 bytes:                    [certain: structural]
 *        char[4] key, u32 mapTo, u32 index, u32 extra
 *        mapTo 7 = RENDERSTYLE_MAPTO_TEXTURE (string in the client): the material's RSDB value for `key` is the
 *        texture for slot `index` (BASE=0, SPEC=1, BUMP=2 in the world styles; LMP1.. lightmaps, CMAP ...).
 *        mapTo 1 = texture factor (LTC1 in the fixed-function interior styles, DIFU, DCOL);
 *        mapTo 5 / 6 / 8 = pixel-shader constants c0 / c1 / c2 (LTC1..3, CMC1/2, ALPH match the ps_1_1 code).
 *        `extra` is 0, 2, 5 or 6 (component selection?).                    [mapTo 7: high; 1,5,6,8: medium; extra: unknown]
 *   lighting material: 4 x (f32[4] rgba, u32 0) ambient, diffuse, emissive, specular; f32 specular power [high]
 *   u32 passCount (1..4), then per pass:
 *     4 x texture stage, 116 bytes each:                                    [layout: certain]
 *       u32 textureParam (0 none, n = texture slot n-1)                     [high]
 *       u32 colorOp, colorArg1, colorArg2, alphaOp, alphaArg1, alphaArg2    [args: high; ops: see COLOR_OPS]
 *           args: 0 current, 1 diffuse, 2 texture, 3 tfactor
 *       u32 uvSource: 0-3 uv set 1-4, 4 camera-space normal, 5 camera-space position, 6 camera-space reflection,
 *           7-9 world-space normal/position/reflection                      [0-6: high (envmap, projected lights)]
 *       u32 addressU, addressV: 0 wrap, 1 clamp, 2 mirror                   [high]
 *       u32 filter: 0 point, 1 bilinear, 2 trilinear, 3 anisotropic         [medium]
 *       bool uvTransformEnable (+3), f32[16] uv matrix (row-major D3D, identity when unused) [certain]
 *       bool projectTexCoord (+3)                                           [high: set only on projected lights]
 *     u32 blendMode (LithTech ERenderStyle_BlendMode):                      [0,1,3,9,10: high; 13: unknown]
 *         0 none, 1 add (1,1), 2 saturate (1-dst,1), 3 alpha (sa,1-sa), 4 (sc,1-sc), 5 (dc,1-dc),
 *         6 (sc,dc), 7 (sc,1), 8 (sa,0), 9 (sa,1), 10 multiply (dc,0)
 *     u32 zMode: 0 read/write, 1 read-only, 3 none ("_noz" styles); 4 additive light passes (treated as read-only,
 *         compare equal); 5 alpha-tested two-sided / envmap_metal (treated as read/write; 2200003b, ~2% of world
 *         material uses). LithTech has a separate ZBufferTestMode; MxO folds it in here. [0,1,3: high; 4/5: low]
 *     u32 cullMode: 0 none (all "twosided"), 1 CCW = back faces, 2 CW = front faces [high]
 *     u32 textureFactor (D3DCOLOR ARGB), u32 alphaRef (0..255)              [high]
 *     bool dynamicLight (+3): 0 in every "fullbright" style                 [high]
 *     u32 alphaTestMode: 0 none, 1 <, 2 <=, 3 >, 4 >=, 5 ==, 6 !=           [0,3,4,6 seen: high]
 *     u32 fillMode: 0 wireframe (only rs_wireframe), 1 solid                [high]
 *     bool useBumpEnvMap (+3), u32 bumpEnvMapStage, f32 bumpScale, f32 bumpOffset [high: lake water]
 *     u8 hasD3DOptions; if set (RSD3DRenderPass):                           [layout: certain; fields: not decoded]
 *       u8 useVertexShader, u8 usePixelShader, u8 expandForSkinning
 *       66 (sub-version 0) or 76 (sub-version 1) u32 of constant-register bindings (left raw)
 *       if useVertexShader: u32 len + vs_1_1 token stream
 *         and, if expandForSkinning or sub-version 1: 3 more u32 len + VS blobs (skinned variants; len 0 = absent)
 *       if usePixelShader: u32 len + ps_1_x / ps_2_0 token stream
 *   end of file (no global D3D options).
 */

export type Cull = 'none' | 'back' | 'front';
export type BlendClass = 'opaque' | 'alphaTest' | 'alphaBlend' | 'additive' | 'multiply' | 'other';
export type TexGen = 'uv' | 'cameraNormal' | 'cameraPosition' | 'cameraReflect' | 'worldNormal' | 'worldPosition' | 'worldReflect';
export type CompareFn = 'never' | 'less' | 'lessEqual' | 'greater' | 'greaterEqual' | 'equal' | 'notEqual' | 'always';
export type Color4 = [number, number, number, number];

export const RSA_VERSION = 5;
const STAGE_BYTES = 116;
const MAPTO_TEXTURE = 7;

/** D3DBLEND values. */
export const D3DBLEND = { ZERO: 1, ONE: 2, SRCCOLOR: 3, INVSRCCOLOR: 4, SRCALPHA: 5, INVSRCALPHA: 6, DESTALPHA: 7, INVDESTALPHA: 8, DESTCOLOR: 9, INVDESTCOLOR: 10 } as const;
const B = D3DBLEND;
/** LithTech blend mode -> [src, dst] D3DBLEND, and its class. */
const BLEND_TABLE: Record<number, [number, number, BlendClass]> = {
  0: [B.ONE, B.ZERO, 'opaque'],
  1: [B.ONE, B.ONE, 'additive'],
  2: [B.INVDESTCOLOR, B.ONE, 'additive'],
  3: [B.SRCALPHA, B.INVSRCALPHA, 'alphaBlend'],
  4: [B.SRCCOLOR, B.INVSRCCOLOR, 'alphaBlend'],
  5: [B.DESTCOLOR, B.INVDESTCOLOR, 'multiply'],
  6: [B.SRCCOLOR, B.DESTCOLOR, 'multiply'],
  7: [B.SRCCOLOR, B.ONE, 'additive'],
  8: [B.SRCALPHA, B.ZERO, 'opaque'],
  9: [B.SRCALPHA, B.ONE, 'additive'],
  10: [B.DESTCOLOR, B.ZERO, 'multiply'],
};

/**
 * Colour/alpha-op names (MxO's own order, not D3DTOP's). Evidence: the fixed-function stages of styles that also carry a
 * ps_1_1 equivalent (rs_envmap: base*v0 + (1-base.a)*env <-> op 7; interior lightmap: lm*LTC1 + v0 <-> op 9;
 * mod2x styles: `add r0,r0,r0` <-> op 4; detail: `add r0,r0,t2_bias` <-> op 10). Unseen values (5, 6, 13+) stay unnamed.
 */
export const COLOR_OPS: Record<number, string> = {
  0: 'disable', 1: 'selectArg1', 2: 'selectArg2', 3: 'modulate', 4: 'modulate2x',
  7: 'modulateInvAlphaAddColor', // arg1 + (1 - arg1.a) * arg2                    [high]
  8: 'blendFactorAlpha',         // only rs_fog (tfactor, texture)                [low]
  9: 'add',                      //                                              [high]
  10: 'addSigned',               // arg1 + arg2 - 0.5 (detail textures)            [medium]
  11: 'dotProduct3',             // fixed-function fallback of the normal-map styles [low]
  12: 'bumpEnvMap',              // only lake water, with useBumpEnvMap            [medium]
};
export const colorOpName = (op: number): string => COLOR_OPS[op] ?? `op${op}`;
export const STAGE_ARGS = ['current', 'diffuse', 'texture', 'tfactor'] as const;
const TEXGEN: TexGen[] = ['uv', 'uv', 'uv', 'uv', 'cameraNormal', 'cameraPosition', 'cameraReflect', 'worldNormal', 'worldPosition', 'worldReflect'];
const ALPHA_TEST: CompareFn[] = ['always', 'less', 'lessEqual', 'greater', 'greaterEqual', 'equal', 'notEqual'];

export interface RsInput {
  key: string;
  /** 7 = texture slot `index`; others route colours to constants (not decoded). */
  mapTo: number;
  index: number;
  extra: number;
}

export interface RsStage {
  /** 0 = no texture, n = texture slot n-1. */
  textureParam: number;
  /** Material RSDB key feeding this stage ('BASE', 'SPEC', ...), `TEX<n>` when no input names the slot, null if none. */
  source: string | null;
  colorOp: number;
  colorArg1: number;
  colorArg2: number;
  alphaOp: number;
  alphaArg1: number;
  alphaArg2: number;
  uvSource: number;
  texGen: TexGen;
  /** Model UV set (0-3) when texGen is 'uv'. */
  uvSet: number;
  addressU: number;
  addressV: number;
  filter: number;
  /** Row-major 4x4 texture matrix when enabled. */
  uvTransform: number[] | null;
  projected: boolean;
}

export interface RsD3DOptions {
  vertexShader: boolean;
  pixelShader: boolean;
  skinned: boolean;
  /** Raw constant-register words (layout not decoded). */
  constants: Int32Array;
  vsBytes?: Uint8Array;
  psBytes?: Uint8Array;
  /** Shader version tokens, e.g. 0xfffe0101 (vs_1_1), 0xffff0101 (ps_1_1). */
  vsVersion?: number;
  psVersion?: number;
}

export interface RsPass {
  /** All four stages as stored. */
  stages: RsStage[];
  blendMode: number;
  zMode: number;
  cullMode: number;
  textureFactor: number;
  alphaRef: number;
  dynamicLight: boolean;
  alphaTestMode: number;
  fillMode: number;
  bumpEnvMap: boolean;
  bumpEnvMapStage: number;
  bumpScale: number;
  bumpOffset: number;
  d3d: RsD3DOptions | null;
}

export interface Lighting { ambient: Color4; diffuse: Color4; emissive: Color4; specular: Color4; specularPower: number }

export interface RenderStyle {
  version: number;
  subVersion: number;
  inputs: RsInput[];
  lighting: Lighting;
  passes: RsPass[];
  // --- derived from pass 0, for the renderer ---
  cull: Cull;
  blend: BlendClass;
  /** Raw LithTech blend mode of pass 0. */
  blendMode: number;
  /** D3DBLEND factors (0 if the mode is unknown). */
  srcFactor: number;
  dstFactor: number;
  alphaTest: boolean;
  alphaFunc: CompareFn;
  /** 0..1 */
  alphaRef: number;
  depthWrite: boolean;
  depthTest: boolean;
  depthCompare: CompareFn;
  /** Active stages of pass 0 (up to the first disabled colour op). */
  stages: RsStage[];
  /** Some active stage samples a texture with reflection/normal texgen. */
  envMap: boolean;
  /** Material key of that env-map texture (e.g. 'SPEC' in rs_envmap, 'BASE' in rs_envmap_metal). */
  envSource: string | null;
  dynamicLight: boolean;
  textureFactor: number;
  wireframe: boolean;
  /** Any pass replaces the fixed-function pipeline with shaders. */
  shaders: boolean;
}

function color(r: Reader): Color4 {
  const c = r.f32s(4) as Color4;
  r.u32();
  return c;
}

function stage(r: Reader, inputs: RsInput[]): RsStage {
  const textureParam = r.u32();
  const colorOp = r.u32(), colorArg1 = r.u32(), colorArg2 = r.u32();
  const alphaOp = r.u32(), alphaArg1 = r.u32(), alphaArg2 = r.u32();
  const uvSource = r.u32();
  const addressU = r.u32(), addressV = r.u32(), filter = r.u32();
  const uvT = r.u8() !== 0; r.skip(3);
  const m = r.f32s(16);
  const projected = r.u8() !== 0; r.skip(3);
  if (textureParam > 8 || colorOp > 64 || uvSource > 32) throw new Error(`rsa: implausible stage (tex ${textureParam}, op ${colorOp}, uv ${uvSource})`);
  let source: string | null = null;
  if (textureParam > 0) source = inputs.find((i) => i.mapTo === MAPTO_TEXTURE && i.index === textureParam - 1)?.key ?? `TEX${textureParam}`;
  return {
    textureParam, source, colorOp, colorArg1, colorArg2, alphaOp, alphaArg1, alphaArg2, uvSource,
    texGen: TEXGEN[uvSource] ?? 'uv', uvSet: uvSource < 4 ? uvSource : 0, addressU, addressV, filter,
    uvTransform: uvT ? m : null, projected,
  };
}

function shaderBlob(r: Reader, allowEmpty: boolean): Uint8Array | undefined {
  const len = r.u32();
  if (len === 0) {
    if (allowEmpty) return undefined;
    throw new Error('rsa: empty shader');
  }
  if (len % 4 || len > r.remaining) throw new Error(`rsa: bad shader length ${len} at 0x${(r.pos - 4).toString(16)}`);
  const b = r.bytesAt(len);
  const ver = new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true);
  if (ver >>> 16 !== 0xfffe && ver >>> 16 !== 0xffff) throw new Error(`rsa: bad shader version token 0x${ver.toString(16)}`);
  return b;
}

function d3dOptions(r: Reader, sub: number): RsD3DOptions {
  const vertexShader = r.u8() !== 0, pixelShader = r.u8() !== 0, skinned = r.u8() !== 0;
  const n = sub ? 76 : 66;
  const constants = new Int32Array(n);
  for (let i = 0; i < n; i++) constants[i] = r.i32();
  const o: RsD3DOptions = { vertexShader, pixelShader, skinned, constants };
  const ver = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true);
  if (vertexShader) {
    o.vsBytes = shaderBlob(r, false); o.vsVersion = ver(o.vsBytes!);
    if (skinned || sub) for (let i = 0; i < 3; i++) shaderBlob(r, sub !== 0);
  }
  if (pixelShader) { o.psBytes = shaderBlob(r, false); o.psVersion = ver(o.psBytes!); }
  return o;
}

function pass(r: Reader, inputs: RsInput[], sub: number): RsPass {
  if (r.remaining < 4 * STAGE_BYTES + 49) throw new Error('rsa: truncated pass');
  const stages = [0, 1, 2, 3].map(() => stage(r, inputs));
  const blendMode = r.u32(), zMode = r.u32(), cullMode = r.u32();
  const textureFactor = r.u32(), alphaRef = r.u32();
  const dynamicLight = r.u8() !== 0; r.skip(3);
  const alphaTestMode = r.u32(), fillMode = r.u32();
  const bumpEnvMap = r.u8() !== 0; r.skip(3);
  const bumpEnvMapStage = r.u32(), bumpScale = r.f32(), bumpOffset = r.f32();
  if (blendMode > 64 || zMode > 16 || cullMode > 2 || alphaTestMode > 7 || fillMode > 2 || alphaRef > 255) {
    throw new Error(`rsa: implausible pass state (blend ${blendMode}, z ${zMode}, cull ${cullMode}, atest ${alphaTestMode})`);
  }
  const has = r.u8();
  if (has > 1) throw new Error(`rsa: bad D3D-options flag ${has}`);
  const d3d = has ? d3dOptions(r, sub) : null;
  return { stages, blendMode, zMode, cullMode, textureFactor, alphaRef, dynamicLight, alphaTestMode, fillMode, bumpEnvMap, bumpEnvMapStage, bumpScale, bumpOffset, d3d };
}

const ENV_TEXGEN = new Set<TexGen>(['cameraNormal', 'cameraReflect', 'worldNormal', 'worldReflect']);

export function activeStages(p: RsPass): RsStage[] {
  const out: RsStage[] = [];
  for (const s of p.stages) { if (s.colorOp === 0) break; out.push(s); }
  return out;
}

/** Fill the renderer-facing summary fields from pass 0. */
function summarize(base: Pick<RenderStyle, 'version' | 'subVersion' | 'inputs' | 'lighting' | 'passes'>): RenderStyle {
  const p = base.passes[0];
  const bt = BLEND_TABLE[p.blendMode];
  const alphaTest = p.alphaTestMode !== 0;
  let blend: BlendClass = bt ? bt[2] : 'other';
  if (blend === 'opaque' && alphaTest) blend = 'alphaTest';
  const stages = activeStages(p);
  let envSource: string | null = null;
  for (const q of base.passes) for (const s of activeStages(q)) if (!envSource && s.source && ENV_TEXGEN.has(s.texGen)) envSource = s.source;
  const depthTest = p.zMode !== 3;
  const depthWrite = p.zMode === 0 || p.zMode === 5;
  return {
    ...base,
    cull: p.cullMode === 1 ? 'back' : p.cullMode === 2 ? 'front' : 'none',
    blend, blendMode: p.blendMode, srcFactor: bt?.[0] ?? 0, dstFactor: bt?.[1] ?? 0,
    alphaTest, alphaFunc: ALPHA_TEST[p.alphaTestMode] ?? 'always', alphaRef: p.alphaRef / 255,
    depthWrite, depthTest, depthCompare: !depthTest ? 'always' : p.zMode === 4 ? 'equal' : 'lessEqual',
    stages, envMap: envSource !== null, envSource,
    dynamicLight: p.dynamicLight, textureFactor: p.textureFactor, wireframe: p.fillMode === 0,
    shaders: base.passes.some((q) => q.d3d !== null),
  };
}

export function parseRsa(bytes: Uint8Array): RenderStyle {
  if (bytes.length < 0x24) throw new Error('rsa: truncated header');
  const r = new Reader(bytes);
  const version = r.u16();
  const kind = r.u16();
  if (version !== RSA_VERSION || kind !== 3) throw new Error(`rsa: unsupported version ${version}/${kind}`);
  const subVersion = r.u32();
  if (subVersion > 1) throw new Error(`rsa: unknown sub-version ${subVersion}`);
  r.pos = 0x14;
  const body = r.u32(); r.u32(); const body2 = r.u32();
  if (body !== bytes.length - 0x20 || body2 !== body) throw new Error(`rsa: body size ${body} does not match file size ${bytes.length}`);
  const nIn = r.u32() - 2;
  if (nIn < 0 || nIn > 64) throw new Error(`rsa: bad input count ${nIn + 2}`);
  const inputs: RsInput[] = [];
  for (let i = 0; i < nIn; i++) inputs.push({ key: r.tag(), mapTo: r.u32(), index: r.u32(), extra: r.u32() });
  const lighting: Lighting = { ambient: color(r), diffuse: color(r), emissive: color(r), specular: color(r), specularPower: r.f32() };
  const nPass = r.u32();
  if (nPass < 1 || nPass > 16) throw new Error(`rsa: bad pass count ${nPass}`);
  const passes: RsPass[] = [];
  for (let i = 0; i < nPass; i++) passes.push(pass(r, inputs, subVersion));
  if (r.remaining !== 0) throw new Error(`rsa: ${r.remaining} trailing bytes`);
  return summarize({ version, subVersion, inputs, lighting, passes });
}

const BASE_STAGE: RsStage = {
  textureParam: 1, source: 'BASE', colorOp: 3, colorArg1: 2, colorArg2: 1, alphaOp: 3, alphaArg1: 2, alphaArg2: 1,
  uvSource: 0, texGen: 'uv', uvSet: 0, addressU: 0, addressV: 0, filter: 2, uvTransform: null, projected: false,
};

/** For missing or unparseable render styles: lit BASE texture, alpha-tested at 0.5, two-sided. */
export const DEFAULT_RENDER_STYLE: RenderStyle = Object.freeze(summarize({
  version: RSA_VERSION, subVersion: 0,
  inputs: [{ key: 'BASE', mapTo: MAPTO_TEXTURE, index: 0, extra: 0 }],
  lighting: { ambient: [1, 1, 1, 1], diffuse: [1, 1, 1, 1], emissive: [0, 0, 0, 0], specular: [0, 0, 0, 0], specularPower: 8 },
  passes: [{
    stages: [BASE_STAGE], blendMode: 0, zMode: 0, cullMode: 0, textureFactor: 0x80808080, alphaRef: 128, dynamicLight: true,
    alphaTestMode: 4, fillMode: 1, bumpEnvMap: false, bumpEnvMapStage: 1, bumpScale: 1, bumpOffset: 0, d3d: null,
  }],
})) as RenderStyle;

const BLEND_BITS: Record<BlendClass, number> = { opaque: 0, alphaTest: 1, alphaBlend: 2, additive: 3, multiply: 4, other: 5 };
const CULL_BITS: Record<Cull, number> = { none: 0, back: 1, front: 2 };

/**
 * Pipeline / uber-shader cache key.
 *   bits 0-2  blend class (0 opaque, 1 alphaTest, 2 alphaBlend, 3 additive, 4 multiply, 5 other)
 *   bits 3-4  cull (0 none, 1 back, 2 front)
 *   bit  5    depth write
 *   bit  6    depth test (compare 'equal' when bit 12 is set, else less-equal)
 *   bit  7    alpha test (also set for blended styles that alpha-test)
 *   bit  8    env map stage
 *   bit  9    dynamic (vertex) lighting; clear = fullbright
 *   bits 10-11 active stage count - 1 of pass 0
 *   bit  12   depth compare equal (additive light passes, zMode 4)
 *   bit  13   pass 0 stage 0 colour op is selectArg (texture only, ignores lighting)
 *   bit  14   shader-driven style (approximated by the uber shader)
 *   bit  15   more than one pass
 */
export function renderStyleKey(rs: RenderStyle): number {
  let k = BLEND_BITS[rs.blend] | (CULL_BITS[rs.cull] << 3);
  if (rs.depthWrite) k |= 1 << 5;
  if (rs.depthTest) k |= 1 << 6;
  if (rs.alphaTest) k |= 1 << 7;
  if (rs.envMap) k |= 1 << 8;
  if (rs.dynamicLight) k |= 1 << 9;
  k |= (Math.max(1, Math.min(4, rs.stages.length)) - 1) << 10;
  if (rs.depthCompare === 'equal') k |= 1 << 12;
  const op0 = rs.stages[0]?.colorOp;
  if (op0 === 1 || op0 === 2) k |= 1 << 13;
  if (rs.shaders) k |= 1 << 14;
  if (rs.passes.length > 1) k |= 1 << 15;
  return k;
}
