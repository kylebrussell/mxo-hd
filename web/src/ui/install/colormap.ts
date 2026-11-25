/**
 * resource/interface/GUI/XML/colormap.xml (loose): the named text colours that .uia text styles refer to
 * ("Text_Normal", "Text_TitleBar", "Text_Btn_V2_Highlighted" ...). Entries are either
 *   <color name="X" value="0xAARRGGBB"/>  or  <color name="X" tl=".." tr=".." br=".." bl=".."/>  (per-corner gradient),
 * some with a string_id (chat channels). Read at runtime from the install.
 */
export const COLORMAP_PATH = 'resource/interface/GUI/XML/colormap.xml';

export interface ColorEntry { name: string; argb: number; corners?: [number, number, number, number]; stringId?: number }

export function parseColormap(xml: string): Map<string, ColorEntry> {
  const out = new Map<string, ColorEntry>();
  const attr = (tag: string, k: string) => new RegExp(`\\b${k}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)?.[1];
  for (const m of xml.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<color\b[^>]*>/gi)) {
    const tag = m[0];
    const name = attr(tag, 'name');
    if (!name) continue;
    const num = (s?: string) => (s && /^0x[0-9a-f]+$/i.test(s.trim()) ? parseInt(s.trim(), 16) >>> 0 : undefined);
    const value = num(attr(tag, 'value'));
    const corners = ['tl', 'tr', 'br', 'bl'].map((k) => num(attr(tag, k)));
    const e: ColorEntry = { name, argb: value ?? corners[0] ?? 0xffffffff };
    if (corners.every((c) => c !== undefined)) e.corners = corners as [number, number, number, number];
    const sid = num(attr(tag, 'string_id'));
    if (sid !== undefined) e.stringId = sid;
    out.set(name.toLowerCase(), e);
  }
  return out;
}

/** ARGB → CSS rgba(). */
export function cssColor(argb: number): string {
  const a = (argb >>> 24) / 255, r = (argb >>> 16) & 255, g = (argb >>> 8) & 255, b = argb & 255;
  return `rgba(${r},${g},${b},${+a.toFixed(3)})`;
}
