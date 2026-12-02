/**
 * play.html?e2e=statusbase: Status_Base.uia text & tooltip parity (./status-base.ts; client.dll viewstatusbase.cpp
 * 0x620f1c60 / 0x620f1a90, native 04-hud-status.jpg).
 *
 * Opens the Status window, verifies:
 *  1. StatusBase_HandleText, StatusBase_LevelText, StatusBase_InfoText match live state.
 *  2. StatusBase_ExperienceText renders stock "cur/next" (0x8000003e) or "XP at Maximum" (0x0200014d) at cap.
 *  3. All five StatusBase_{Belief,Perception,Focus,Reason,Vitality}Text widgets render plain integers (no "(N spent)"
 *     suffix), carry .uia-tip, and expose the stock "Base: <n>\nBonus: 0" tooltip.
 *  4. Closes Status cleanly so the check is rerunnable.
 */
import type { Hud } from '../index';
import { STATUS_BASE_ATTRIBUTES, statusExperienceText } from './status-base';

export interface StatusBaseE2eOptions { hud: Hud; log(s: string): void }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);
const widgetText = (name: string) => {
  const w = q(`[data-name="${name}"]`);
  const t = w?.querySelector<HTMLElement>('.uia-text');
  return t?.dataset.src ?? t?.textContent ?? w?.textContent ?? '';
};
async function until<T>(f: () => T | null | undefined | false, what: string, ms = 15000, step = 150): Promise<T> {
  const end = performance.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() > end) throw new Error('timed out waiting for ' + what);
    await sleep(step);
  }
}

export async function statusBaseE2e(o: StatusBaseE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const out: Record<string, unknown> = {};
  try {
    hud.toggle('character', true);
    await until(() => {
      const exp = widgetText('StatusBase_ExperienceText');
      return !!exp && STATUS_BASE_ATTRIBUTES.every((a) => /^\d+$/.test(widgetText(a.widget).trim()));
    }, 'Status_Base fields rendered', 20000, 150);
    await sleep(300);

    const rawStr = (id: number) => hud.core.data.str(id);
    const wantExp = statusExperienceText(rawStr, st.exp);
    const gotHandle = widgetText('StatusBase_HandleText');
    const gotLevel = widgetText('StatusBase_LevelText');
    const gotExp = widgetText('StatusBase_ExperienceText');
    const gotInfo = widgetText('StatusBase_InfoText');

    const attrs = STATUS_BASE_ATTRIBUTES.map((a) => {
      const el = q(`[data-name="${a.widget}"]`);
      const text = widgetText(a.widget);
      const val = st.attributes.get(a.id);
      const wantVal = val !== undefined ? val.toLocaleString('en-US') : '';
      const tip = el?.title ?? '';
      const hasTipClass = !!el?.classList.contains('uia-tip');
      const tipOk = tip.includes(a.name) && tip.includes(`Base: ${val}`) && tip.includes('Bonus: 0');
      const plainOk = text === wantVal && !/spent/i.test(text);
      return { name: a.name, text, wantVal, hasTipClass, tip, pass: plainOk && hasTipClass && tipOk };
    });

    const handleOk = gotHandle === st.self.name;
    const levelOk = gotLevel === (st.self.level ? st.self.level.toLocaleString('en-US') : '');
    const expOk = gotExp === wantExp && (wantExp.includes('/') || wantExp === (rawStr(0x0200014d) ?? 'XP at Maximum'));
    const infoOk = gotInfo === st.info.toLocaleString('en-US');

    hud.toggle('character', false);
    await until(() => !q('[data-name="Status_MainWnd"]')?.checkVisibility?.(), 'Status window closed', 5000, 100).catch(() => undefined);

    Object.assign(out, {
      handle: { got: gotHandle, want: st.self.name, ok: handleOk },
      level: { got: gotLevel, want: st.self.level, ok: levelOk },
      experience: { got: gotExp, want: wantExp, raw: st.exp, ok: expOk },
      info: { got: gotInfo, want: st.info.toLocaleString('en-US'), ok: infoOk },
      attrs,
      pass: handleOk && levelOk && expOk && infoOk && attrs.every((a) => a.pass),
    });
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message });
  } finally {
    try { hud.toggle('character', false); } catch { /* ignore */ }
  }
  log(`statusbase e2e: ${JSON.stringify(out)}`);
  return out;
}
