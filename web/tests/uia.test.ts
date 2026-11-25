import { describe, expect, it } from 'vitest';
import { parseUia, walkUia, findWidget, UIA_SNAP, UIA_RECORD, UIA_BLOCK, UIA_HEADER } from '../src/formats/uia';

/** SYNTHETIC .uia builder: every byte comes from the layout documented in src/formats/uia.ts. */
interface SImage { state: number; rid?: number; nmap?: number; src?: [number, number, number, number]; colors?: number[]; keys?: [number, number, number][]; frame?: [number, number] }
interface SWidget { cls: number; name: string; action?: string; rect: [number, number, number, number]; align?: [number, number]; text?: number; help?: number; font?: number; snap?: [number, number]; styles?: string[]; images?: SImage[]; children?: SWidget[] }

function record(w: SWidget): Uint8Array {
  const imgs = w.images ?? [];
  const keyBytes = imgs.reduce((a, i) => a + (i.keys?.length ?? 0) * 12, 0);
  const b = new Uint8Array(UIA_RECORD + imgs.length * UIA_BLOCK + keyBytes);
  const v = new DataView(b.buffer);
  const u = (o: number, x: number) => v.setUint32(o, x >>> 0, true);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) b[o + i] = s.charCodeAt(i); };
  u(0x00, w.align?.[0] ?? 3); u(0x04, w.align?.[1] ?? 7);
  u(0x40, 19);
  u(0x4c, w.snap?.[0] ?? 0); u(0x50, w.snap?.[1] ?? 0);
  u(0x58, w.text ? 0x100 : 0);
  w.rect.forEach((x, i) => v.setInt32(0x5c + i * 4, x, true));
  u(0x6c, w.text ?? 0); u(0x70, w.help ?? 0); u(0x78, w.font ?? 0);
  for (let i = 0; i < 4; i++) u(0xa0 + i * 4, 0xffffffff);
  const styles = w.styles ?? ['Text_Normal', 'Text_Disabled', 'Text_Highlighted', 'Text_Pressed', 'Text_List_Header', 'Text_List_Hover', 'Text_List_Item', 'Text_List_Selected'];
  styles.forEach((s, i) => str(0xb0 + i * 64, s));
  // Stale editor bytes after a terminator must be ignored.
  str(0xb0 + 64 * 1 + 20, 'stale');
  u(0x2b4, 0x6000ff40);
  str(0x2c8, (w.action ?? 'NoOp').padEnd(4, '\0'));
  str(0x2cc, w.name);
  u(0x34c, w.cls);
  u(0x354, w.children?.length ?? 0);
  u(0x358, imgs.length);
  for (let i = 0; i < 20; i++) u(0x35c + i * 4, 0x10d00000 + i * 8); // heap pointers
  let p = UIA_RECORD;
  for (const im of imgs) {
    u(p, im.state); u(p + 8, im.rid ?? 0); u(p + 0x10, im.nmap ?? 0);
    (im.src ?? [0, 0, 64, 64]).forEach((x, i) => v.setInt32(p + 0x18 + i * 4, x, true));
    (im.colors ?? [0xffffffff, 0xffffffff, 0xffffffff, 0xffffffff]).forEach((c, i) => u(p + 0x28 + i * 4, c));
    u(p + 0x48, im.keys?.length ?? 0); u(p + 0x4c, im.frame?.[0] ?? 0); u(p + 0x50, im.frame?.[1] ?? 0); u(p + 0x54, 0x11223344); u(p + 0x58, 1);
    p += UIA_BLOCK;
    for (const k of im.keys ?? []) { u(p, k[0]); u(p + 4, k[1]); u(p + 8, k[2]); p += 12; }
  }
  return b;
}

function file(roots: SWidget[], w = 800, h = 600): Uint8Array {
  const parts: Uint8Array[] = [];
  const head = new Uint8Array(UIA_HEADER);
  const hv = new DataView(head.buffer);
  hv.setUint32(0, 19, true); hv.setUint32(4, w, true); hv.setUint32(8, h, true); hv.setUint32(12, 0x8600dead, true);
  parts.push(head);
  const emit = (x: SWidget) => { parts.push(record(x)); for (const c of x.children ?? []) emit(c); };
  roots.forEach(emit);
  const out = new Uint8Array(parts.reduce((a, b) => a + b.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

describe('.uia layouts (synthetic)', () => {
  const layout = file([
    {
      cls: 9, name: 'Test_Window', rect: [100, 50, 200, 150], snap: [10, 0],
      images: [
        { state: 0, rid: 0x28000b57, src: [190, 24, 2, 2] },
        { state: 12, rid: 0x28000b57, src: [108, 2, 83, 23] },
        { state: 13, rid: 0x28000b57, src: [190, 2, 1, 23] },
      ],
      children: [
        { cls: 8, name: 'Test_Title', action: 'Move', rect: [104, 52, 150, 15], align: [1, 7], text: 0x01000057, font: 0, snap: [9, 2] },
        {
          cls: 0, name: 'Test_Button_Close', action: 'ICls', rect: [280, 54, 15, 15], text: 0x01000003,
          images: [{ state: 0, rid: 0xc0000006, src: [192, 42, 15, 15] }, { state: 4 }, { state: 6, rid: 0xc0000006, src: [208, 42, 15, 15] }, { state: 8, rid: 0xc0000006, src: [224, 42, 15, 15] }],
        },
        { cls: 7, name: 'Test_Anim', rect: [110, 80, 32, 32], images: [{ state: 0, rid: 0x28000cd8, src: [0, 0, 16, 512], frame: [16, 32], keys: [[0, 0, 50], [0, 32, 50], [0, 64, 1000]] }],
          children: [{ cls: 5, name: 'Test_Progress', rect: [110, 120, 100, 6], images: [{ state: 0 }, { state: 9, rid: 0xc0000006, src: [2, 146, 126, 9] }] }] },
      ],
    },
    { cls: 8, name: 'Second_Root', rect: [0, 0, 10, 10] },
  ]);

  it('reads the header and every record to the end of the file', () => {
    const l = parseUia(layout);
    expect([l.version, l.width, l.height, l.trailing]).toEqual([19, 800, 600, 0]);
    expect(l.widgets.map((w) => w.name)).toEqual(['Test_Window', 'Test_Title', 'Test_Button_Close', 'Test_Anim', 'Test_Progress', 'Second_Root']);
    expect(l.widgets.map((w) => w.className)).toEqual(['Window', 'StaticText', 'Button', 'StaticImage', 'Progress', 'StaticText']);
  });

  it('rebuilds the tree from the depth-first child counts', () => {
    const l = parseUia(layout);
    expect(l.roots.map((r) => r.name)).toEqual(['Test_Window', 'Second_Root']);
    const win = l.roots[0];
    expect(win.children.map((c) => c.name)).toEqual(['Test_Title', 'Test_Button_Close', 'Test_Anim']);
    expect(findWidget(l, 'test_progress')!.parent!.name).toBe('Test_Anim');
    expect([...walkUia(l.roots)].length).toBe(6);
  });

  it('decodes rects, text, alignment, styles and action tags', () => {
    const l = parseUia(layout);
    const t = findWidget(l, 'Test_Title')!;
    expect([t.x, t.y, t.w, t.h]).toEqual([104, 52, 150, 15]);
    expect([t.hAlign, t.vAlign, t.textId, t.action]).toEqual([1, 7, 0x01000057, 'Move']);
    expect(t.styles[0]).toBe('Text_Normal');
    expect(t.styles[1]).toBe('Text_Disabled'); // stale bytes after the NUL are not part of the name
    expect(t.selectColor).toBe(0x6000ff40);
  });

  it('decodes the SnapTo corners (0x4c top-left, 0x50 bottom-right)', () => {
    const l = parseUia(layout);
    expect([l.roots[0].snapTL, l.roots[0].snapBR]).toEqual([10, 0]);
    const t = findWidget(l, 'Test_Title')!;
    expect([UIA_SNAP[t.snapTL].name, UIA_SNAP[t.snapBR].h]).toEqual(['TopLeft', 'r']);
  });

  it('decodes image blocks: states, texture rids, source rects and flip-book keys', () => {
    const l = parseUia(layout);
    const b = findWidget(l, 'Test_Button_Close')!;
    expect(b.images.map((i) => i.state)).toEqual([0, 4, 6, 8]);
    expect(b.images[2].rid).toBe(0xc0000006);
    expect(b.images[2].src).toEqual({ x: 208, y: 42, w: 15, h: 15 });
    expect(b.images[1].rid).toBe(0);
    const a = findWidget(l, 'Test_Anim')!;
    expect(a.images[0].keys).toEqual([{ sx: 0, sy: 0, ms: 50 }, { sx: 0, sy: 32, ms: 50 }, { sx: 0, sy: 64, ms: 1000 }]);
    expect(a.images[0].frame).toEqual({ w: 16, h: 32 });
    // The child after a keyed record still parses (keys are inline, not padding).
    expect(findWidget(l, 'Test_Progress')!.images[1].src.w).toBe(126);
  });

  it('accepts the empty layout (header only) and rejects other versions', () => {
    const empty = file([]);
    expect(parseUia(empty).widgets).toEqual([]);
    const bad = layout.slice();
    bad[0] = 18;
    expect(() => parseUia(bad)).toThrow(/version/);
    const badRec = layout.slice();
    new DataView(badRec.buffer).setUint32(UIA_HEADER + 0x40, 7, true);
    expect(() => parseUia(badRec)).toThrow(/record 0/);
  });

  it('reports bytes after the last record', () => {
    const extra = new Uint8Array(layout.length + 8);
    extra.set(layout);
    expect(parseUia(extra).trailing).toBe(8);
  });
});

import { parseColormap, cssColor } from '../src/ui/install/colormap';
import { fillParams } from '../src/ui/uia/render';
import { spriteStyle } from '../src/ui/uia/art';

describe('colormap.xml (synthetic)', () => {
  const xml = `<?xml version="1.0"?><colormap>
    <!-- <color name="Commented" value="0xFF000000"/> -->
    <color name="Text_Normal" value="0xFFFFFFFF"/>
    <color name="Text_Chat_Area" string_id="0x010003dd" value="0xFF40FF40" />
    <color name="_Verts" tl="0xFF4AF85B" tr="0x804AF85B" br="0x004AF85B" bl="0xFF000000"/>
  </colormap>`;
  it('reads single values, string ids and per-corner colours; ignores comments', () => {
    const m = parseColormap(xml);
    expect([...m.keys()]).toEqual(['text_normal', 'text_chat_area', '_verts']);
    expect(m.get('text_chat_area')).toEqual({ name: 'Text_Chat_Area', argb: 0xff40ff40, stringId: 0x010003dd });
    expect(m.get('_verts')!.corners).toEqual([0xff4af85b, 0x804af85b, 0x004af85b, 0xff000000]);
    expect(cssColor(0x8040ff40)).toBe('rgba(64,255,64,0.502)');
  });
});

describe('uia rendering helpers', () => {
  it('fills client-string parameters in order', () => {
    expect(fillParams('{c:00FFFF}Selected Mission:{/c} {c:00FF00}%s{/c}', 'Courier')).toBe('{c:00FFFF}Selected Mission:{/c} {c:00FF00}Courier{/c}');
    expect(fillParams('Information: %U', '1,000')).toBe('Information: 1,000');
    expect(fillParams('%d of %d', 3)).toBe('3 of ');
  });
  it('maps a texture source rect onto a box (scaled sprite)', () => {
    expect(spriteStyle({ width: 512, height: 512 }, { x: 192, y: 42, w: 15, h: 15 }, 15, 15)).toEqual({ size: '512px 512px', position: '-192px -42px' });
    // a 1-texel edge stretched to 100 px
    expect(spriteStyle({ width: 256, height: 256 }, { x: 48, y: 243, w: 35, h: 1 }, 35, 100)).toEqual({ size: '256px 25600px', position: '-48px -24300px' });
  });
});
