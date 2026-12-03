import { describe, expect, it } from 'vitest';
import { parseRich, layoutText, type UiFont } from '../src/ui/uia/font';
import { snapForPoint, anchorPoint, designPoint } from '../src/ui/uia/hud';
import { snapRect } from '../src/ui/uia/render';
import { HudPrefsStore, sanitizePrefs, HUD_PREFS_KEY, LEGACY_HUD_PREFS_KEY, importLayout } from '../src/ui/prefs';
import { snapFrame } from '../src/ui/layout-geometry';
import { buddyAddRecord, buddyRemoveRecord, parseBuddy, pingRecord, parsePing, expForLevel, levelProgress, BUDDY_STATUS } from '../src/ui/social';
import type { Ffa } from '../src/formats/ffa';

/** A synthetic font: every glyph 5 px wide, space 3, line 15 (no page needed for layout). */
function font(): UiFont {
  const glyphs = new Map<number, { code: number; x: number; y: number; w: number; pad: [number, number] }>();
  for (let c = 0x21; c < 0x7f; c++) glyphs.set(c, { code: c, x: 0, y: 0, w: 5, pad: [0, 0] });
  const ffa: Ffa = { size: 10, lineHeight: 15, baseline: 11, spaceWidth: 3, firstCode: 0x21, header: new Uint8Array(20), map: new Map(), glyphs };
  return { cls: 0, ffa, page: { width: 1, height: 1 } as any, scaled: new Map() };
}

describe('bitmap text layout', () => {
  it('parses the client markup into coloured, bold runs', () => {
    expect(parseRich('{c:00FFFF}Selected Mission:{/c} {c:00FF00}%s{/c}')).toEqual([
      { text: 'Selected Mission:', color: '#00FFFF', bold: false, italic: false },
      { text: ' ', color: undefined, bold: false, italic: false },
      { text: '%s', color: '#00FF00', bold: false, italic: false },
    ]);
    expect(parseRich('a{b}b{/b}')[1]).toMatchObject({ text: 'b', bold: true });
  });

  it("sets glyphs 1 px apart and spaces at the font's space width", () => {
    const [l] = layoutText(font(), parseRich('ab c'));
    expect(l.glyphs.map((g) => g.x)).toEqual([0, 6, 12, 15]);
    expect(l.width).toBe(20);
  });

  it('wraps at spaces, breaks hard at newlines and splits words longer than the line', () => {
    const f = font();
    const lines = layoutText(f, parseRich('aaa bbb ccc'), 40);
    expect(lines.map((l) => l.glyphs.map((g) => String.fromCharCode(g.code)).join(''))).toEqual(['aaa bbb', 'ccc']);
    expect(layoutText(f, parseRich('a\nb')).length).toBe(2);
    const long = layoutText(f, parseRich('aaaaaaaaaa'), 20);
    expect(long.length).toBe(4);
    expect(Math.max(...long.map((l) => l.width))).toBeLessThanOrEqual(20);
  });
});

describe('screen anchoring by SnapTo', () => {
  it("keeps a layout's distance to the screen point its SnapTo names", () => {
    // Player_Window (610,0) snaps top-right: on a 1600-wide screen it stays flush right.
    expect(anchorPoint(10, 610, 0, 1600, 900)).toEqual({ x: 1410, y: 0 });
    // ToolBar (150,6) top-centre; Chat (1,370) bottom-left; Map (499,342) bottom-right; dialogs centre.
    expect(anchorPoint(7, 150, 6, 1600, 900)).toEqual({ x: 550, y: 6 });
    expect(anchorPoint(11, 1, 370, 1600, 900)).toEqual({ x: 1, y: 670 });
    expect(anchorPoint(12, 499, 342, 1600, 900)).toEqual({ x: 1299, y: 642 });
    expect(anchorPoint(13, 294, 193, 1600, 900)).toEqual({ x: 694, y: 343 });
    // At the design size every snap is the identity.
    for (const s of [0, 7, 8, 9, 10, 11, 12, 13]) expect(anchorPoint(s, 123, 45, 800, 600)).toEqual({ x: 123, y: 45 });
  });

  it('inverts (dropping a window) and picks the snap point by screen thirds', () => {
    for (const s of [7, 9, 10, 11, 12, 13]) {
      const p = anchorPoint(s, 300, 200, 2560, 1080);
      expect(designPoint(s, p.x, p.y, 2560, 1080)).toEqual({ x: 300, y: 200 });
    }
    expect(snapForPoint(100, 100, 1920, 1080)).toBe(9);
    expect(snapForPoint(1800, 50, 1920, 1080)).toBe(10);
    expect(snapForPoint(960, 1000, 1920, 1080)).toBe(8);
    expect(snapForPoint(960, 540, 1920, 1080)).toBe(13);
  });

  it('lays children of a resized window out by their two SnapTo corners', () => {
    const before = { x: 1, y: 370, w: 273, h: 229 }, after = { x: 1, y: 370, w: 373, h: 329 };
    // Chat_Text_Title: 9/2 (top-left, right edge follows): stretches in width only.
    expect(snapRect({ x: 5, y: 374, w: 221, h: 15 }, before, after, 9, 2)).toEqual({ x: 5, y: 374, w: 321, h: 15 });
    // Chat_List_Anchor: 9/12: stretches both ways.
    expect(snapRect({ x: 6, y: 469, w: 252, h: 85 }, before, after, 9, 12)).toEqual({ x: 6, y: 469, w: 352, h: 185 });
    // Chat_Text_Input: 11/2: stays at the bottom, stretches in width.
    expect(snapRect({ x: 6, y: 560, w: 247, h: 34 }, before, after, 11, 2)).toEqual({ x: 6, y: 660, w: 347, h: 34 });
    // Chat_Button_Minimize: 10/0: follows the top-right corner, same size.
    expect(snapRect({ x: 254, y: 374, w: 16, h: 16 }, before, after, 10, 0)).toEqual({ x: 354, y: 374, w: 16, h: 16 });
  });
});

describe('HUD preferences (localStorage)', () => {
  const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m }; };
  it('saves window positions and options per browser, and resets them', () => {
    const ls = mem();
    const a = new HudPrefsStore(ls);
    a.setWindow('inventory', { snap: 12, x: 500, y: 60 });
    a.set({ bitmapFonts: false });
    const b = new HudPrefsStore(ls);
    expect(b.prefs.windows.inventory).toEqual({ snap: 12, x: 500, y: 60 });
    expect(b.prefs.bitmapFonts).toBe(false);
    b.reset();
    expect(ls.m.has(HUD_PREFS_KEY)).toBe(false);
    expect(new HudPrefsStore(ls).prefs.bitmapFonts).toBe(true);
  });
  it('drops malformed entries', () => {
    const p = sanitizePrefs({ windows: { a: { snap: 99, x: 1, y: 2 }, b: { snap: 9, x: 'x', y: 2 }, c: { snap: 9, x: 1.6, y: 2 } }, bitmapFonts: 'yes', chatStreams: { area: { on: false, panel: 'text' }, team: { on: 1 } } });
    expect(Object.keys(p.windows)).toEqual(['c']);
    expect(p.windows.c.x).toBe(2);
    expect(p.bitmapFonts).toBe(true);
    expect(p.chatStreams.area.on).toBe(false);
    expect(p.chatStreams.team.on).toBe(true);
  });
  it('migrates v1 positions, chat dimensions and settings to v2', () => {
    const ls = mem();
    ls.setItem(LEGACY_HUD_PREFS_KEY, JSON.stringify({
      windows: { chat: { snap: 11, x: 30, y: 420 }, inventory: { snap: 10, x: 430, y: 36 } },
      chatSize: { w: 350, h: 260 }, bitmapFonts: false, secondHotbar: false,
      chatStreams: { team: { on: false, panel: 'system' } },
    }));
    const saved = new HudPrefsStore(ls).prefs;
    expect(saved.windows).toEqual({ chat: { snap: 11, x: 30, y: 420 }, inventory: { snap: 10, x: 430, y: 36 } });
    expect(saved).toMatchObject({ chatSize: { w: 350, h: 260 }, bitmapFonts: false, secondHotbar: false,
      chatStreams: { team: { on: false, panel: 'system' } }, frames: {}, profiles: [] });
    expect(JSON.parse(ls.getItem(HUD_PREFS_KEY)!)).toEqual(saved);
  });
  it('saves isolated layout snapshots and exchanges them as versioned JSON', () => {
    const ls = mem(), store = new HudPrefsStore(ls);
    store.setWindow('chat', { snap: 11, x: 15, y: 390 });
    store.setFrame('target', { scale: 1.5, opacity: .6, hidden: true });
    store.set({ chatSize: { w: 360, h: 240 }, snapGrid: true });
    store.saveLayout('Exploration');
    store.duplicateLayout('Exploration', 'Copy');
    store.renameLayout('Copy', 'Combat');
    store.resetFrame('target');
    store.resetWindows();
    expect(store.prefs.frames).toEqual({});
    expect(store.prefs.chatSize).toBeUndefined();
    store.loadLayout('Combat');
    expect(store.prefs.frames.target).toEqual({ scale: 1.5, opacity: .6, hidden: true });
    expect(store.prefs.windows.chat).toEqual({ snap: 11, x: 15, y: 390 });
    expect(store.prefs.snapGrid).toBe(true);
    expect(store.prefs.chatSize).toEqual({ w: 360, h: 240 });
    const current = JSON.parse(store.exportLayout());
    expect(current).toMatchObject({ version: 2, name: 'Current layout' });
    expect(current.layout).toEqual(JSON.parse(store.exportLayout('Combat')).layout);
    const portable = store.exportLayout('Combat');
    const elsewhere = new HudPrefsStore(ls);
    expect(() => elsewhere.importLayout(portable)).toThrow('already exists');
    elsewhere.deleteLayout('Combat');
    expect(elsewhere.importLayout(portable)).toBe('Combat');
    expect(elsewhere.exportLayout('Combat')).toBe(portable);
  });
  it('rejects unknown fields and unsafe frame keys before importing via the sanitizer', () => {
    expect(() => importLayout('{"version":2,"name":"A","layout":{"windows":{"chat":{"snap":9,"x":0,"y":1,"future":true}}}}')).toThrow('unknown field');
    expect(() => importLayout('{"version":2,"name":"A","layout":{"frames":{"__proto__":{}}}}')).toThrow('Invalid frame name');
    expect(importLayout('{"version":2,"name":"A","layout":{"frames":{"chat":{"scale":4,"opacity":0.5}}}}').layout.frames.chat)
      .toEqual({ scale: 2, opacity: .5 });
  });
});

it('snaps dragged frames to the grid and aligns nearby leading or trailing edges', () => {
  const rect = { x: 34, y: 45, w: 50, h: 20 };
  expect(snapFrame(rect, [], true, false)).toMatchObject({ x: 36, y: 48 });
  expect(snapFrame(rect, [{ x: 80, y: 44, w: 33, h: 8 }], true, true))
    .toEqual({ x: 30, y: 44, guideX: 80, guideY: 44 });
});

describe('buddy list, latency echo and experience', () => {
  const sized = (s: string) => [s.length + 1, 0, ...[...s].map((c) => c.charCodeAt(0)), 0];
  it('encodes buddy add/remove with the world prefix', () => {
    expect([...buddyAddRecord('Neo')].slice(0, 6)).toEqual([0x80, 0xd6, 0x04, 0x00, 22, 0]);
    expect(String.fromCharCode(...buddyAddRecord('Neo').slice(6, -1))).toBe('SOE+MXO+Recursion+Neo');
    expect(buddyRemoveRecord('Neo')[1]).toBe(0xda);
  });
  it("decodes the server's buddy records (handle at the offset in bytes 2-3)", () => {
    const h = sized('SOE+MXO+Recursion+Trinity');
    expect(parseBuddy(new Uint8Array([0x80, 0xd7, 0x08, 0x00, 0x3b, 0, 0, 0x8e, ...h]))).toEqual({ kind: 'status', handle: 'Trinity', status: BUDDY_STATUS.online, code: 0x8e00003b });
    expect(parseBuddy(new Uint8Array([0x80, 0xde, 0x05, 0x00, 0x00, ...h]))).toEqual({ kind: 'online', handle: 'Trinity', quiet: false });
    expect(parseBuddy(new Uint8Array([0x80, 0xde, 0x05, 0x00, 0x01, ...h]))).toEqual({ kind: 'online', handle: 'Trinity', quiet: true });
    expect(parseBuddy(new Uint8Array([0x80, 0xdf, 0x04, 0x00, ...h]))).toEqual({ kind: 'offline', handle: 'Trinity' });
    expect(parseBuddy(new Uint8Array([0x80, 0xdb, 0x08, 0x00, 0x84, 0, 0, 0x8e, ...h]))).toEqual({ kind: 'removed', handle: 'Trinity', code: 0x8e000084 });
    expect(parseBuddy(new Uint8Array([0x80, 0xd7, 0x40, 0x00, 0, 0]))).toBeNull();
  });
  it('round-trips the 81 4d echo token', () => {
    expect(parsePing(pingRecord(0xdeadbeef))).toBe(0xdeadbeef);
    expect(parsePing(new Uint8Array([0x81, 0x4e, 0, 0, 0, 0]))).toBeNull();
  });
  it("uses the client's level thresholds", () => {
    expect([1, 2, 3, 10, 11, 50].map(expForLevel)).toEqual([0, 500, 5000, 1282500, 1925000, 296082500]);
    expect(levelProgress(expForLevel(12), 12)).toBe(0);
    expect(levelProgress((expForLevel(12) + expForLevel(13)) / 2, 12)).toBeCloseTo(0.5);
    expect(levelProgress(1, 50)).toBe(1);
  });
});
