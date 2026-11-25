import { Reader, cString } from './bin';

/**
 * .uia: the client's UI layouts (resource/interface/GUI/layouts/<WxH>/*.uia, 228 files, all packed in
 * interface_interlock_materials.pkb). Reverse-engineered from the 7.6005 install; see docs/UIA.md for the evidence.
 *
 * The file is a flat, depth-first dump of fixed-layout widget records (the editor wrote its structs out, so unused
 * buffers keep stale bytes and a block of heap pointers survives in every record):
 *
 *   header 0x14: u32 version (19), u32 design width, u32 design height, 2 x u32 (unused, often stale)
 *   records, depth-first; a record is followed by its `childCount` children (each with their own subtrees).
 *
 * Record, 0x3ac + N * 0x5c bytes plus 12 bytes per animation key (offsets from the record start):
 *   0x000 u32 text hAlign (1 left, 2 right, 3 centre)   0x004 u32 text vAlign (5 top, 6 bottom, 7 middle)
 *   0x00c..0x03c u32 x 13: per-class parameters (slider range, list sizes, padding ...)
 *   0x040 u32 19 (record version)
 *   0x04c u32 SnapTo_TopLeft, 0x050 u32 SnapTo_BottomRight (see UIA_SNAP): where the widget's corners stay when its
 *         parent (the screen, for a root) changes size
 *   0x058 u32 text flags (0x100 = has text)
 *   0x05c i32 x, y, w, h       design-space rect (pixels at the design size), absolute, not parent-relative
 *   0x06c u32 text string id (stringtable_client), 0x070 u32 tooltip/help string id
 *   0x074 u32 flags  0x078 u32 font class (1 tiny, 0 small, 2 medium, 3 large: the FranklinGothic .ffa sizes 9/10/12/13)
 *   0x098 u32 FX rid (CUIFX), 0x09c f32 FX scale/alpha
 *   0x0a0 u32 x 4 ARGB tint per state
 *   0x0b0 char[64] x 8: text styles (normal, disabled, highlighted, pressed, list header, hover, item, selected)
 *   0x2b0 u32 x 4: 0x2b4 = selection colour (ARGB)
 *   0x2c4 u32 ?  0x2c8 char[4] action tag ("NoOp", "Move", "Resz", "ChAT" ...)  0x2cc char[128] widget name
 *   0x34c u32 class id (see UIA_CLASS)  0x350 u32 ?  0x354 u32 child count  0x358 u32 N image blocks
 *   0x35c u32 x 20: stale heap pointers from the editor (ignored)
 *   0x3ac N x 0x5c image blocks, each followed by its animation keys:
 *     +0x00 u32 state  +0x04 u32 ?  +0x08 u32 texture rid  +0x0c u32 ?  +0x10 u32 normal-map rid  +0x14 u32 ?
 *     +0x18 i32 sx, sy, sw, sh   source rect in the texture (texels)
 *     +0x28 u32 x 4 ARGB colour per corner/state
 *     +0x48 u32 key count, +0x4c u32 frame w, +0x50 u32 frame h, +0x54 stale pointer, +0x58 u32 flags
 *     then key count x (u32 sx, u32 sy, u32 duration ms): a flip-book over the same texture
 */

export const UIA_HEADER = 0x14;
export const UIA_RECORD = 0x3ac;
export const UIA_BLOCK = 0x5c;
export const UIA_KEY = 12;
export const UIA_VERSION = 19;

/** Class ids (record 0x34c), established from the editor's default names ("CUIButton-3" ...) across all files. */
export const UIA_CLASS: Record<number, string> = {
  0: 'Button', 1: 'Check', 2: 'DropDownList', 3: 'List', 4: 'Option', 5: 'Progress', 6: 'Slider',
  7: 'StaticImage', 8: 'StaticText', 9: 'Window', 15: 'TreeList', 16: 'EditText', 18: 'FX',
};

/** Pixel size and line height of each font class, from the headers of frankgoth_{tiny,small,medium,large}.ffa. */
export const UIA_FONT: Record<number, { px: number; line: number; ffa: string }> = {
  1: { px: 9, line: 12, ffa: 'frankgoth_tiny' }, 0: { px: 10, line: 15, ffa: 'frankgoth_small' },
  2: { px: 12, line: 17, ffa: 'frankgoth_medium' }, 3: { px: 13, line: 18, ffa: 'frankgoth_large' },
};

/**
 * SnapTo values (record 0x04c SnapTo_TopLeft, 0x050 SnapTo_BottomRight; property names from client.dll's
 * cuiwidgetmanager.cpp, the client's saved UI state writes `<SnapTo loc="%i"/>`). Established from where the 7,138
 * widgets sit in their parents: Player_Window 10 (top right), ToolBar 7 (top centre), Chat 11 (bottom left), Map 12,
 * Compass 8, message boxes 13; children of the resizable Chat/Map windows pair e.g. 9 (title, top-left) with 2
 * (stretches to the right edge) or 12 (lists, stretch both ways), and sliders' scroll-down buttons use 4 (bottom).
 * Each value names the parent point the corner keeps its distance to; 0 is none (the design position, top-left).
 * 1 and 3 never occur; they are inferred as Left and Top.
 */
export const UIA_SNAP: Record<number, { h: 'l' | 'c' | 'r' | ''; v: 't' | 'm' | 'b' | ''; name: string }> = {
  0: { h: '', v: '', name: 'None' }, 1: { h: 'l', v: '', name: 'Left' }, 2: { h: 'r', v: '', name: 'Right' },
  3: { h: '', v: 't', name: 'Top' }, 4: { h: '', v: 'b', name: 'Bottom' }, 5: { h: 'l', v: 'm', name: 'Left' },
  6: { h: 'r', v: 'm', name: 'Right' }, 7: { h: 'c', v: 't', name: 'TopCenter' }, 8: { h: 'c', v: 'b', name: 'BottomCenter' },
  9: { h: 'l', v: 't', name: 'TopLeft' }, 10: { h: 'r', v: 't', name: 'TopRight' }, 11: { h: 'l', v: 'b', name: 'BottomLeft' },
  12: { h: 'r', v: 'b', name: 'BottomRight' }, 13: { h: 'c', v: 'm', name: 'Center' },
};

export interface UiaKey { sx: number; sy: number; ms: number }
export interface UiaImage {
  state: number;
  rid: number;
  nmapRid: number;
  /** Source rect in the texture, texels. */
  src: { x: number; y: number; w: number; h: number };
  colors: number[];
  frame: { w: number; h: number };
  flags: number;
  keys: UiaKey[];
  raw: number[];
}
export interface UiaWidget {
  index: number;
  offset: number;
  classId: number;
  className: string;
  name: string;
  action: string;
  hAlign: number;
  vAlign: number;
  x: number; y: number; w: number; h: number;
  textId: number;
  helpId: number;
  textFlags: number;
  /** SnapTo_TopLeft / SnapTo_BottomRight (UIA_SNAP). */
  snapTL: number;
  snapBR: number;
  /** Font class: 1 tiny, 0 small, 2 medium, 3 large (resource/fonts/FranklinGothic/frankgoth_*.ffa). */
  font: number;
  flags: number;
  fxRid: number;
  fxScale: number;
  tints: number[];
  styles: string[];
  selectColor: number;
  images: UiaImage[];
  children: UiaWidget[];
  parent?: UiaWidget;
  /** The 0x00..0x58 header words, kept for analysis and for class-specific parameters. */
  params: number[];
}
export interface UiaLayout {
  version: number;
  width: number;
  height: number;
  roots: UiaWidget[];
  widgets: UiaWidget[];
  /** Bytes after the last record (0 for every file of the 7.6005 install). */
  trailing: number;
  /** Children promised by child counts but missing at the end of the file (0 for every file of the install). */
  missingChildren: number;
}

function fixedString(bytes: Uint8Array, off: number, max: number): string {
  return cString(bytes.subarray(off, off + max), 0);
}

function readWidget(bytes: Uint8Array, r: Reader, index: number): { w: UiaWidget; childCount: number } {
  const offset = r.pos;
  r.need(UIA_RECORD);
  const v = r.view;
  const u = (o: number) => v.getUint32(offset + o, true);
  const i = (o: number) => v.getInt32(offset + o, true);
  if (u(0x40) !== UIA_VERSION) throw new Error(`uia: record ${index} at 0x${offset.toString(16)} has version ${u(0x40)}`);
  const params: number[] = [];
  for (let o = 0; o < 0x5c; o += 4) params.push(u(o));
  const styles: string[] = [];
  for (let k = 0; k < 8; k++) styles.push(fixedString(bytes, offset + 0xb0 + k * 64, 64));
  const nImages = u(0x358);
  if (nImages > 64) throw new Error(`uia: record ${index} claims ${nImages} image blocks`);
  const classId = u(0x34c);
  const w: UiaWidget = {
    index, offset, classId, className: UIA_CLASS[classId] ?? `class${classId}`,
    name: fixedString(bytes, offset + 0x2cc, 128),
    action: String.fromCharCode(...bytes.subarray(offset + 0x2c8, offset + 0x2cc)).replace(/\0.*$/, ''),
    hAlign: u(0x00), vAlign: u(0x04),
    x: i(0x5c), y: i(0x60), w: i(0x64), h: i(0x68),
    textId: u(0x6c), helpId: u(0x70), textFlags: u(0x58), flags: u(0x74), font: u(0x78), snapTL: u(0x4c), snapBR: u(0x50),
    fxRid: u(0x98), fxScale: v.getFloat32(offset + 0x9c, true),
    tints: [u(0xa0), u(0xa4), u(0xa8), u(0xac)],
    styles, selectColor: u(0x2b4), images: [], children: [], params,
  };
  const childCount = u(0x354);
  r.pos = offset + UIA_RECORD;
  for (let k = 0; k < nImages; k++) {
    const b = r.pos;
    r.need(UIA_BLOCK);
    const bu = (o: number) => v.getUint32(b + o, true);
    const bi = (o: number) => v.getInt32(b + o, true);
    const raw: number[] = [];
    for (let o = 0; o < UIA_BLOCK; o += 4) raw.push(bu(o));
    const nKeys = bu(0x48);
    if (nKeys > 4096) throw new Error(`uia: record ${index} image ${k} claims ${nKeys} keys`);
    r.pos = b + UIA_BLOCK;
    const keys: UiaKey[] = [];
    for (let n = 0; n < nKeys; n++) keys.push({ sx: r.i32(), sy: r.i32(), ms: r.u32() });
    w.images.push({
      state: bu(0x00), rid: bu(0x08), nmapRid: bu(0x10),
      src: { x: bi(0x18), y: bi(0x1c), w: bi(0x20), h: bi(0x24) },
      colors: [bu(0x28), bu(0x2c), bu(0x30), bu(0x34)],
      frame: { w: bu(0x4c), h: bu(0x50) }, flags: bu(0x58), keys, raw,
    });
  }
  return { w, childCount };
}

export function parseUia(bytes: Uint8Array): UiaLayout {
  const r = new Reader(bytes);
  const version = r.u32();
  if (version !== UIA_VERSION) throw new Error(`uia: unsupported version ${version}`);
  const width = r.u32();
  const height = r.u32();
  r.pos = UIA_HEADER;
  const layout: UiaLayout = { version, width, height, roots: [], widgets: [], trailing: 0, missingChildren: 0 };
  // Depth-first: a stack of (widget, children still to read).
  const stack: { w: UiaWidget; left: number }[] = [];
  while (r.remaining >= UIA_RECORD) {
    const { w, childCount } = readWidget(bytes, r, layout.widgets.length);
    layout.widgets.push(w);
    while (stack.length && stack[stack.length - 1].left === 0) stack.pop();
    if (stack.length) {
      const top = stack[stack.length - 1];
      top.left--;
      w.parent = top.w;
      top.w.children.push(w);
    } else layout.roots.push(w);
    stack.push({ w, left: childCount });
  }
  layout.trailing = r.remaining;
  layout.missingChildren = stack.reduce((a, s) => a + s.left, 0);
  return layout;
}

/** Depth-first walk. */
export function* walkUia(ws: UiaWidget[]): Generator<UiaWidget> {
  for (const w of ws) { yield w; yield* walkUia(w.children); }
}

export function findWidget(layout: UiaLayout, name: string): UiaWidget | undefined {
  const n = name.toLowerCase();
  return layout.widgets.find((w) => w.name.toLowerCase() === n);
}
