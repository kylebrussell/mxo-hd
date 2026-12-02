/**
 * play.html?e2e=targetcon: Target.uia Target_Label_Name con-level colour (./target-con.ts; client.dll
 * viewtarget.cpp 0x621014d3 -> 0x625a81d0 -> 0x6258dfa0 -> 0x6211b140) and Target_Label_Level cyan colour
 * (Target.uia Text_Player_Level, 0xFF00BFF3).
 *
 * Against the disposable server's world NPCs & peers at Mara:
 *  1. Targets one character from each distinct con colour present in view (e.g. Char_Con_Unworthy/LotBelow for low
 *     Mara mobs, Char_Con_YourLevel for equal-level targets, Char_Con_Impossible for high-level Agents).
 *  2. Requires >= 2 distinct con colours verified, each matching colormap.xml in dataset.conStyle, dataset.color, AND
 *     the actual brightest ink pixel rendered on Target_Label_Name's bitmap-font canvas (or computed DOM colour).
 *  3. Verifies Target_Label_Level renders in Target.uia's Text_Player_Level colour (#00bff3).
 *  4. Clears the target and verifies Target_Label_Name resets to Char_Con_WayBelow and Target_Window hides again.
 */
import type { Hud } from '../index';
import { targetNameColor } from './target-con';

export interface TargetConE2eOptions { hud: Hud; log(s: string): void }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 15000, step = 150): Promise<T> {
  const end = performance.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() > end) throw new Error('timed out waiting for ' + what);
    await sleep(step);
  }
}

function parseHexRgb(css: string): [number, number, number] | null {
  const h = /^#([0-9a-f]{6})$/i.exec(css.trim());
  if (h) return [parseInt(h[1].slice(0, 2), 16), parseInt(h[1].slice(2, 4), 16), parseInt(h[1].slice(4, 6), 16)];
  const r = /^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/i.exec(css.trim());
  if (r) return [Number(r[1]), Number(r[2]), Number(r[3])];
  return null;
}

/** Samples the brightest ink pixel (max r+g+b with alpha >= 200) drawn on a widget's bitmap-font canvas, if present. */
function canvasInkRgb(el: HTMLElement | null): [number, number, number] | null {
  const cv = el?.querySelector<HTMLCanvasElement>('canvas');
  if (!cv || !cv.width || !cv.height) return null;
  const g = cv.getContext('2d');
  if (!g) return null;
  const d = g.getImageData(0, 0, cv.width, cv.height).data;
  let best: [number, number, number] | null = null;
  let bestSum = -1;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 200) continue;
    const sum = d[i] + d[i + 1] + d[i + 2];
    if (sum > bestSum) { bestSum = sum; best = [d[i], d[i + 1], d[i + 2]]; }
  }
  return best;
}

function rgbClose(a: [number, number, number] | null, b: [number, number, number] | null, tol = 28): boolean {
  return !!a && !!b && Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;
}

export async function targetConE2e(o: TargetConE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const out: Record<string, unknown> = {};
  const wantColor = (style: string) => hud.skin?.color(style, '') ?? '';
  try {
    const candidates = await until(() => {
      if (!q('[data-name="Target_Label_Name"]') || !st.self.level) return null;
      const list = [...st.entities.values()].filter((e) => e.kind !== 'object' && e.level != null);
      const distinct = new Set(list.map((e) => targetNameColor(e, st.self.level)));
      return distinct.size >= 2 ? list : null;
    }, 'at least 2 distinct con-level targets in view', 25000, 250);

    // Pick one representative entity per distinct con style present in view.
    const byStyle = new Map<string, (typeof candidates)[number]>();
    for (const e of candidates) {
      const s = targetNameColor(e, st.self.level);
      if (!byStyle.has(s)) byStyle.set(s, e);
    }

    const checks: Record<string, unknown>[] = [];
    let levelCheck: Record<string, unknown> | null = null;

    for (const [wantStyle, en] of byStyle) {
      const wantCss = wantColor(wantStyle);
      const wantRgb = parseHexRgb(wantCss);
      hud.send.target(en.view);
      await until(() => {
        const el = q('[data-name="Target_Label_Name"]');
        const txt = el?.querySelector<HTMLElement>('.uia-text')?.dataset.src ?? el?.textContent ?? '';
        return st.target === en.view && el?.dataset.conStyle === wantStyle && txt === en.name;
      }, `Target_Label_Name rendered for ${en.name}`, 8000, 100);
      await sleep(200);

      const nameEl = q('[data-name="Target_Label_Name"]');
      const gotStyle = nameEl?.dataset.conStyle ?? null;
      const gotCss = nameEl?.dataset.color ?? null;
      const textEl = nameEl?.querySelector<HTMLElement>('.uia-text') ?? null;
      const inkRgb = canvasInkRgb(nameEl) ?? parseHexRgb(textEl ? getComputedStyle(textEl).color : '');
      const pixelOk = rgbClose(inkRgb, wantRgb);
      checks.push({
        view: en.view, name: en.name, kind: en.kind, level: en.level, selfLevel: st.self.level,
        wantStyle, gotStyle, wantCss, gotCss, wantRgb, inkRgb,
        pass: !!wantCss && gotStyle === wantStyle && gotCss === wantCss && pixelOk,
      });

      if (!levelCheck && en.level != null) {
        const lvlEl = q('[data-name="Target_Label_Level"]');
        const lvlWantCss = wantColor('Text_Player_Level');
        const lvlWantRgb = parseHexRgb(lvlWantCss);
        const lvlTextEl = lvlEl?.querySelector<HTMLElement>('.uia-text') ?? null;
        const lvlInkRgb = canvasInkRgb(lvlEl) ?? parseHexRgb(lvlTextEl ? getComputedStyle(lvlTextEl).color : '');
        levelCheck = {
          level: en.level, wantCss: lvlWantCss, wantRgb: lvlWantRgb, inkRgb: lvlInkRgb,
          pass: !!lvlWantCss && rgbClose(lvlInkRgb, lvlWantRgb),
        };
      }
    }

    // Clear target -> Target_Label_Name resets to Char_Con_WayBelow and Target_Window hides.
    hud.send.target(null);
    await until(() => {
      const w = q('[data-name="Target_Window"]');
      const n = q('[data-name="Target_Label_Name"]');
      return st.target === null && !!w?.classList.contains('uia-target-clear') && n?.dataset.conStyle === 'Char_Con_WayBelow';
    }, 'target cleared to Char_Con_WayBelow', 8000, 100);
    const cleared = {
      conStyle: q('[data-name="Target_Label_Name"]')?.dataset.conStyle ?? null,
      color: q('[data-name="Target_Label_Name"]')?.dataset.color ?? null,
      hidden: !!q('[data-name="Target_Window"]')?.classList.contains('uia-target-clear'),
    };
    const clearOk = cleared.conStyle === 'Char_Con_WayBelow' && cleared.color === wantColor('Char_Con_WayBelow') && cleared.hidden;

    Object.assign(out, {
      selfLevel: st.self.level,
      distinctStyles: [...byStyle.keys()],
      checks,
      levelCheck,
      cleared,
      pass: checks.length >= 2 && checks.every((c) => c.pass === true) && levelCheck?.pass === true && clearOk,
    });
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message });
  } finally {
    try { hud.send.target(null); } catch { /* ignore */ }
  }
  log(`targetcon e2e: ${JSON.stringify(out)}`);
  return out;
}
