/**
 * .ffa: the client's bitmap fonts (resource/fonts/**.ffa, 13 files in zmisc_1.pkb; libltui's CUIWideBitmapFont).
 * Each font has one glyph page, `<name>_000.txa` next to it (white glyphs, coverage in alpha). Reverse-engineered
 * from the 7.6005 install; all 13 files parse to the last byte (tools/probe-ffa.ts cover, docs/UIA.md).
 *
 *   0x00  u8 flags?(0/1)  u8 0  u8 1  u8 space advance (px)  u16 x 2 (0x100 or 0x80: 8.8 fixed scales?)
 *   0x08  u16 size (px)   0x0a u16 line height (px)   0x0c u16 first glyph code (0x21)   0x0e u16 ?   0x10 i32 -1
 *   0x14  1024 x u32      stale editor heap pointers (non-zero exactly for the pages below; ignored)
 *   0x1014 character map: 256 pages, each u8 present; a present page holds 256 x u16, the code a character is drawn
 *         as (0 = none). Mostly identity; it folds e.g. U+2013/2014 to '-' and, in matrix.ffa, a-z to A-Z
 *   glyphs: 256 pages, each u8 present; a present page holds 256 entries of u8 present, then for a present glyph
 *         8 bytes: u8 0, u8 (stale), u8 width, u8 0, u16 x, u16 y   (the glyph is width x line height at x, y)
 *   last  u8 baseline-like value (11 for the 10 px FranklinGothic small, whose 'H' ends at 13; not used)
 *
 * No kerning data exists in the format; the space glyph has no bitmap and advances by the header's space width.
 */

export const FFA_POINTER_TABLE = 0x14;
export const FFA_MAPS = 0x1014;

export interface FfaGlyph {
  code: number;
  x: number;
  y: number;
  w: number;
  /** The two bytes around the width that are not understood (0 and 0 in every file of the install). */
  pad: [number, number];
}

export interface Ffa {
  /** Pixel size the font was rendered at. */
  size: number;
  /** Line height, and the height of every glyph cell in the page. */
  lineHeight: number;
  /**
   * The file's last byte: close to the baseline (px from the top of a line) but 0–3 px above the bottom of 'H' in
   * the page, so it is kept for reference only (low confidence); glyph cells carry their own vertical placement.
   */
  baseline: number;
  /** Advance of a space (U+0020), which has no glyph. */
  spaceWidth: number;
  firstCode: number;
  /** The 0x14 header bytes as read. */
  header: Uint8Array;
  /** code → the code it is drawn as (only for codes the map lists). */
  map: Map<number, number>;
  glyphs: Map<number, FfaGlyph>;
}

export function parseFfa(bytes: Uint8Array): Ffa {
  if (bytes.length < FFA_MAPS + 512 + 1) throw new Error(`ffa: ${bytes.length} bytes is too short`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (o: number) => dv.getUint16(o, true);
  const size = u16(8), lineHeight = u16(10);
  if (!size || !lineHeight || lineHeight > 256) throw new Error(`ffa: implausible size ${size} / line height ${lineHeight}`);
  let p = FFA_MAPS;
  const need = (n: number) => { if (p + n > bytes.length) throw new Error(`ffa: truncated at 0x${p.toString(16)}`); };
  const map = new Map<number, number>();
  for (let page = 0; page < 256; page++) {
    need(1);
    const flag = bytes[p++];
    if (!flag) continue;
    if (flag !== 1) throw new Error(`ffa: character page ${page} has flag ${flag}`);
    need(512);
    for (let i = 0; i < 256; i++) { const v = u16(p + i * 2); if (v) map.set(page * 256 + i, v); }
    p += 512;
  }
  const glyphs = new Map<number, FfaGlyph>();
  for (let page = 0; page < 256; page++) {
    need(1);
    const flag = bytes[p++];
    if (!flag) continue;
    if (flag !== 1) throw new Error(`ffa: glyph page ${page} has flag ${flag}`);
    for (let i = 0; i < 256; i++) {
      need(1);
      const present = bytes[p++];
      if (!present) continue;
      if (present !== 1) throw new Error(`ffa: glyph ${(page * 256 + i).toString(16)} has flag ${present}`);
      need(8);
      const code = page * 256 + i;
      glyphs.set(code, { code, pad: [bytes[p], bytes[p + 3]], w: bytes[p + 2], x: u16(p + 4), y: u16(p + 6) });
      p += 8;
    }
  }
  need(1);
  const baseline = bytes[p++];
  if (p !== bytes.length) throw new Error(`ffa: ${bytes.length - p} trailing bytes`);
  return { size, lineHeight, baseline, spaceWidth: bytes[3], firstCode: u16(12), header: bytes.slice(0, FFA_POINTER_TABLE), map, glyphs };
}

/** The glyph a character is drawn with: through the character map, then the glyph table; undefined if none. */
export function ffaGlyph(f: Ffa, code: number): FfaGlyph | undefined {
  return f.glyphs.get(f.map.get(code) ?? code) ?? f.glyphs.get(code);
}

/**
 * Pixels between glyphs. The format has no spacing field; the page packs glyphs 2 px apart and some fonts' ink bleeds
 * 1 px into that gap (fgm10/12, frankgoth_medium), so glyphs are drawn with a 1 px margin and set 1 px apart, which
 * matches the spacing in retail screenshots of the chat window.
 */
export const FFA_TRACKING = 1;

/** Advance of one character in px (space and unmapped characters included). */
export function ffaAdvance(f: Ffa, code: number): number {
  if (code === 0x20 || code === 0xa0) return f.spaceWidth;
  const g = ffaGlyph(f, code);
  return g ? g.w + FFA_TRACKING : f.spaceWidth;
}

/** Width of a run of text in px (no trailing tracking). */
export function ffaMeasure(f: Ffa, text: string): number {
  let w = 0;
  for (const ch of text) w += ffaAdvance(f, ch.codePointAt(0)!);
  return text.length ? w - (ffaGlyph(f, text.codePointAt(text.length - 1)!) ? FFA_TRACKING : 0) : 0;
}
