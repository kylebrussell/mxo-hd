import { describe, expect, it } from 'vitest';
import { parseFfa, ffaGlyph, ffaAdvance, ffaMeasure, FFA_MAPS, FFA_TRACKING } from '../src/formats/ffa';

/** SYNTHETIC .ffa builder: every byte follows the layout documented in src/formats/ffa.ts. */
function buildFfa(o: { size: number; line: number; baseline: number; space: number; glyphs: [number, [number, number, number]][]; map?: [number, number][]; stale?: boolean }): Uint8Array {
  const out: number[] = [];
  const u8 = (v: number) => out.push(v & 255);
  const u16 = (v: number) => { u8(v); u8(v >> 8); };
  u8(1); u8(0); u8(1); u8(o.space); u16(0x100); u16(0x100); u16(o.size); u16(o.line); u16(0x21); u16(1); u16(0xffff); u16(0xffff);
  for (let i = 0; i < 1024; i++) { const ptr = o.stale && i % 97 === 0 ? 0x00d85d00 + i : 0; u16(ptr); u16(ptr >> 16); }
  const map = new Map<number, number>(o.map ?? o.glyphs.map(([c]) => [c, c] as [number, number]));
  for (let page = 0; page < 256; page++) {
    if (![...map.keys()].some((c) => c >> 8 === page)) { u8(0); continue; }
    u8(1);
    for (let i = 0; i < 256; i++) u16(map.get(page * 256 + i) ?? 0);
  }
  const gl = new Map(o.glyphs);
  for (let page = 0; page < 256; page++) {
    if (![...gl.keys()].some((c) => c >> 8 === page)) { u8(0); continue; }
    u8(1);
    for (let i = 0; i < 256; i++) {
      const g = gl.get(page * 256 + i);
      if (!g) { u8(0); continue; }
      u8(1); u8(0); u8(0xbe); u8(g[2]); u8(0); u16(g[0]); u16(g[1]); // 0xbe: the stale byte the editor left
    }
  }
  u8(o.baseline);
  return new Uint8Array(out);
}

const sample = () => buildFfa({
  size: 10, line: 15, baseline: 11, space: 3, stale: true,
  glyphs: [[0x21, [1, 0, 2]], [0x41, [5, 0, 8]], [0x42, [15, 0, 6]], [0x2d, [23, 0, 3]], [0x416, [1, 17, 9]]],
  map: [[0x21, 0x21], [0x41, 0x41], [0x42, 0x42], [0x2d, 0x2d], [0x2013, 0x2d], [0x61, 0x41], [0x416, 0x416]],
});

describe('ffa bitmap fonts', () => {
  it('parses the header, the character map and the glyph pages to the last byte', () => {
    const f = parseFfa(sample());
    expect(f.size).toBe(10);
    expect(f.lineHeight).toBe(15);
    expect(f.baseline).toBe(11);
    expect(f.spaceWidth).toBe(3);
    expect(f.firstCode).toBe(0x21);
    expect(f.glyphs.size).toBe(5);
    expect(f.glyphs.get(0x41)).toEqual({ code: 0x41, x: 5, y: 0, w: 8, pad: [0, 0] });
    expect(f.glyphs.get(0x416)).toMatchObject({ x: 1, y: 17, w: 9 }); // a glyph on page 4 (Cyrillic)
    expect(f.map.get(0x2013)).toBe(0x2d);
  });

  it('draws characters through the map (folded dashes, case folding) and measures with tracking', () => {
    const f = parseFfa(sample());
    expect(ffaGlyph(f, 0x2013)?.code).toBe(0x2d);
    expect(ffaGlyph(f, 0x61)?.code).toBe(0x41);
    expect(ffaGlyph(f, 0x7a)).toBeUndefined();
    expect(ffaAdvance(f, 0x20)).toBe(3);
    expect(ffaAdvance(f, 0x41)).toBe(8 + FFA_TRACKING);
    expect(ffaMeasure(f, 'AB')).toBe(8 + FFA_TRACKING + 6);
    expect(ffaMeasure(f, 'A B')).toBe(8 + FFA_TRACKING + 3 + 6);
    expect(ffaMeasure(f, '')).toBe(0);
  });

  it('rejects truncated files, bad page flags and trailing bytes', () => {
    const b = sample();
    expect(() => parseFfa(b.subarray(0, b.length - 1))).toThrow(/truncated/);
    expect(() => parseFfa(new Uint8Array([...b, 0]))).toThrow(/trailing/);
    const bad = b.slice();
    bad[FFA_MAPS] = 2;
    expect(() => parseFfa(bad)).toThrow(/flag 2/);
    expect(() => parseFfa(new Uint8Array(100))).toThrow(/short/);
  });
});
