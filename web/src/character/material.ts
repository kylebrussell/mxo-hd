/**
 * Character material tokens (resource/characters/shared/main_character_library.mla and the RSI library's own
 * library) name D3D9 render styles (.rsa, not decoded yet). The behaviour below is read off the render-style file
 * names those tokens point at (rs_alphablend, rs_color_mod_shiny_ps_twosided, rs_decal_tfactor1_uv12 ...), which
 * is enough to draw them plausibly:
 *   colorMod   base colour is tinted by CMC1 where the CMAP mask is set (shirt/coat/pants/hair colours)
 *   decal      a DECL texture is blended over the base by its alpha (logos, tattoos, make-up); decalUV2 uses uv set 2
 *   alphaBlend sorted, no depth write (hair cards, lashes); alphaTest cut-out; twoSided no culling; fullbright unlit
 */
export interface MaterialTraits {
  colorMod: boolean;
  decal: boolean;
  decalUV2: boolean;
  alphaBlend: boolean;
  alphaTest: boolean;
  twoSided: boolean;
  fullbright: boolean;
  hidden: boolean;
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
