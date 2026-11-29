/**
 * Character material tokens (resource/characters/shared/main_character_library.mla and the RSI library's own
 * library) name D3D9 render styles (.rsa). `CharacterMaterials.traits` decodes them (the shared MaterialDesc in
 * src/render/material.ts, the same one the world renderer uses) and derives the traits below from the style's
 * passes and stages. `materialTraits(token)` is the old name-based table, kept only as a fallback when a library
 * or style can't be read:
 *   colorMod   base colour is tinted by CMC1 where the CMAP mask is set (shirt/coat/pants/hair colours)
 *   decal      a DECL texture is blended over the base by its alpha (logos, tattoos, make-up); decalUV2 uses uv set 2
 *   alphaBlend sorted, no depth write (hair cards, lashes); alphaTest cut-out; twoSided no culling; fullbright unlit
 */
import type { AssetStore } from '../assets';
import { parseMaterialLibrary } from '../formats/mla';
import { parseRsa } from '../formats/rsa';
import { MaterialDesc, materialFromRenderStyle } from '../render/material';

export interface MaterialTraits {
  colorMod: boolean;
  decal: boolean;
  decalUV2: boolean;
  alphaBlend: boolean;
  alphaTest: boolean;
  twoSided: boolean;
  fullbright: boolean;
  hidden: boolean;
  /** The decoded render style, when the token resolved (else the traits are name-based). */
  desc?: MaterialDesc;
}

/** Traits from a decoded material description. */
export function traitsFromMaterial(token: string, m: MaterialDesc): MaterialTraits {
  return {
    colorMod: !!m.colorMask,
    decal: !!m.decal,
    decalUV2: !!m.decal && m.decalUv === 1,
    alphaBlend: m.blend === 'alphaBlend' || m.blend === 'additive',
    alphaTest: m.alphaTest,
    twoSided: m.cull === 'none',
    fullbright: m.fullbright,
    hidden: token === 'wire' || token === '\0\0\0\0',
    desc: m,
  };
}

/** Resolves character material tokens through their library's render styles (cached per library and style). */
export class CharacterMaterials {
  private libs = new Map<number, Promise<Map<string, number> | null>>();
  private styles = new Map<number, Promise<MaterialDesc | null>>();
  constructor(private store: AssetStore) {}

  async traits(libraryRid: number, token: string): Promise<MaterialTraits> {
    const fallback = materialTraits(token);
    if (fallback.hidden || !libraryRid) return fallback;
    let lib = this.libs.get(libraryRid);
    if (!lib) {
      lib = (async () => {
        if (!this.store.has(libraryRid)) return null;
        const m = parseMaterialLibrary(await this.store.read(libraryRid));
        return new Map([...m].map(([k, v]) => [k, v.renderStyle] as [string, number]));
      })().catch(() => null);
      this.libs.set(libraryRid, lib);
    }
    const rs = (await lib)?.get(token);
    if (!rs) return fallback;
    let st = this.styles.get(rs);
    if (!st) {
      st = (async () => (this.store.has(rs) ? materialFromRenderStyle(parseRsa(await this.store.read(rs))) : null))().catch(() => null);
      this.styles.set(rs, st);
    }
    const desc = await st;
    return desc ? traitsFromMaterial(token, desc) : fallback;
  }
}

const set = (s: string) => new Set(s.split(/\s+/).filter(Boolean));
const COLOR_MOD = set('PSC1 PSCS PCMS PCTW SCMO SCMS SCM2 SCMD SCD2 SCD3 SCD4 SCD5 SCD6 CMD0 CMDS CMDT PSCA PSCT SCM1 PSTW RWCM RWSM RWSD RWDS RWST RWSS RWD1 RW2C RWSA RWCA');
const DECAL = set('DECL DCFB DCT1 DCT2 SKDC SKDF SKD1 SKD2 SCMD SCD2 SCD3 SCD4 SCD5 SCD6 CMD0 CMDS CMDT RWSD RWDS RWDC RWSF RWT1 RWT2 RWSS RWD1 RW2C RWCA DFB2');
const DECAL_UV2 = set('DCT2 SKD2 SCD4 SCD5 SCD6 RWDS RWT2 RW2C RWCA');
const ALPHA_BLEND = set('ALPH TRAN ~002');
const ALPHA_TEST = set('PSCA PSCT SCM1 RWSA PSCS PSTW SCD6 RWCA');
const TWO_SIDED = set('PCTW LETW LFTW DE2S SCM2 PSCT PSTW CMDT RWST DFB2');
const FULLBRIGHT = set('DCFB SKDF FULB DFB2 RWSF');

export function materialTraits(token: string): MaterialTraits {
  return {
    colorMod: COLOR_MOD.has(token),
    decal: DECAL.has(token),
    decalUV2: DECAL_UV2.has(token),
    alphaBlend: ALPHA_BLEND.has(token),
    // '0000' (no library, 656 parts, mostly hair and lashes) draws as an alpha-tested two-sided default.
    alphaTest: ALPHA_TEST.has(token) || ALPHA_BLEND.has(token) || token === '0000',
    twoSided: TWO_SIDED.has(token) || ALPHA_BLEND.has(token) || token === '0000',
    fullbright: FULLBRIGHT.has(token),
    hidden: token === 'wire' || token === '\0\0\0\0',
  };
}
