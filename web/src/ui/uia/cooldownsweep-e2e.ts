/**
 * play.html?e2e=cooldownsweep: ToolBar.uia stock CUIWipe radial cooldown sweep (./toolbar-cooldown.ts; client.dll
 * ViewToolBar::Setup 0x621064c7, UpdateSlot 0x62104654, CUIWipe 0x6243a2d0 / 0x6243a510 / 0x6243af90).
 *
 * Ensures Awakened (2) + Hyper-Sprint (184, 5s reuse on toggle-off per AbilityBuffs.cs:978) are loaded on ToolBar.uia,
 * toggles Hyper-Sprint ON then OFF via its hotbar Button_Item slot, and verifies the full CUIWipe lifecycle:
 *  1. Before cooldown, the slot's .uia-cd-wipe child inside Image_IconN is hidden (data-active="0").
 *  2. On toggle-off + real server 80 bd 01 (5s), .uia-cd-wipe becomes visible over the 32x32 Image_IconN with
 *     conic-gradient(from 0deg, rgba(0, 0, 0, 0.502) ...), Button_ItemN has .uia-cooldown and no yellow digits.
 *  3. Over ~1.2 s the sweep advances smoothly across multiple rAF frames (remainDeg strictly decreasing with >= 3
 *     distinct intermediate angles).
 *  4. Stepping to another pane hides the wipe (data-active="0"); stepping back restores it while still cooling.
 *  5. When the 5s cooldown expires naturally, .uia-cd-wipe returns to hidden (data-active="0") automatically.
 *  6. Restores original pane and unloads Hyper-Sprint if loaded here so the check is cleanly rerunnable.
 */
import type { Hud } from '../index';
import { isAbilityDescriptor } from '../../net/items';
import { abilities } from '../../combat/e2e-abilities';

export interface CooldownSweepE2eOptions {
  hud: Hud;
  log(s: string): void;
  combat?: { activeBuffs(): { ability: number }[] } | null;
}

const AWAKENED = 2;
const HYPER_SPRINT = 184; // Awakened 1, toggle buff, 25 IS, 5s reuse timer on toggle-off (AbilityCooldowns.cs:57)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);

async function until<T>(f: () => T | null | undefined | false, what: string, ms = 15000, step = 100): Promise<T> {
  const end = performance.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() > end) throw new Error('timed out waiting for ' + what);
    await sleep(step);
  }
}

export async function cooldownSweepE2e(o: CooldownSweepE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const out: Record<string, unknown> = {};
  const ab = abilities(hud);
  let loadedHere: number[] = [];
  let steppedPane = false;
  try {
    await until(() => !!q('[data-name="Button_Item1"]') && st.known.length > 0, 'ToolBar and known abilities', 25000);
    const owned = () => st.known.some((k) => k.id === HYPER_SPRINT && isAbilityDescriptor(k.descriptor));
    const loadedIndex = () => {
      const sorted = [...st.loaded.entries()].sort((a, b) => a[0] - b[0]);
      return sorted.findIndex(([, a]) => a.id === HYPER_SPRINT);
    };

    if (!owned()) {
      hud.send.chat(`?additem ${(0x80000000 + HYPER_SPRINT * 1024) >>> 0}`);
      await until(() => [...st.inventory.values()].some((i) => i.goid === 46), 'Hyper-Sprint code in bag', 10000);
      hud.send.chat('?codeupload');
      await until(() => owned(), 'Hyper-Sprint in archive', 10000);
    }
    const wantLoad = [AWAKENED, HYPER_SPRINT].filter((id) => !ab.loadedIds().has(id));
    if (wantLoad.length) {
      const failed = await ab.load(wantLoad);
      if (failed.length) throw new Error(`failed to load ${JSON.stringify(failed)}`);
      loadedHere = wantLoad.filter((id) => id !== AWAKENED);
    }
    await until(() => loadedIndex() >= 0, 'Hyper-Sprint loaded onto ToolBar', 10000);

    // Wait for IS >= 25 and any lingering cooldown from a prior run to finish.
    await until(() => st.self.is >= 25, 'Inner Strength >= 25', 15000, 150);
    const existing = st.cooldowns.get(HYPER_SPRINT);
    if (existing && existing.until > performance.now()) {
      await until(() => {
        const c = st.cooldowns.get(HYPER_SPRINT);
        return !c || c.until <= performance.now();
      }, 'prior Hyper-Sprint cooldown to clear', 12000, 150);
    }

    // Ensure pane shows Hyper-Sprint on row 0.
    const idx = loadedIndex();
    const targetPane = Math.floor(idx / 10);
    const slotNum = (idx % 10) + 1;
    const nextBtn = q('[data-name="Button_ToolBar_Next"]');
    const prevBtn = q('[data-name="Button_ToolBar_Previous"]');
    for (let guard = 0; guard < 10; guard++) {
      const paneText = q('[data-name="Text_ToolBar_Pane"] .uia-text')?.dataset.src
        ?? q('[data-name="Text_ToolBar_Pane"]')?.textContent?.trim();
      if (Number(paneText) === targetPane + 1) break;
      nextBtn?.click();
      await sleep(100);
    }

    const btnEl = await until(() => q(`[data-name="Button_Item${slotNum}"]`), `Button_Item${slotNum}`, 5000);
    const iconEl = await until(() => q(`[data-name="Image_Icon${slotNum}"]`), `Image_Icon${slotNum}`, 5000);
    const wipeEl = await until(() => iconEl.querySelector<HTMLElement>(':scope > .uia-cd-wipe'), `Image_Icon${slotNum} > .uia-cd-wipe`, 5000);

    // 1. Before cooldown: wipe is hidden.
    await until(() => wipeEl.dataset.active === '0' && wipeEl.classList.contains('uia-hidden'), 'wipe hidden before cast', 5000);
    const before = {
      active: wipeEl.dataset.active,
      hidden: wipeEl.classList.contains('uia-hidden'),
      parentIsIcon: wipeEl.parentElement === iconEl,
    };

    // 2. Toggle Hyper-Sprint ON (wait for active buff + server's 0.5s DuplicateAbilityWindowSeconds), then toggle OFF
    // via hotbar click -> server emits 80 bd 01 (5s).
    hud.send.target(null);
    const hasBuff = () => !!o.combat?.activeBuffs().some((b) => b.ability === HYPER_SPRINT);
    if (!hasBuff()) {
      btnEl.click();
      await until(hasBuff, 'Hyper-Sprint active buff after hotbar click', 10000, 80);
      await sleep(650);
    }
    btnEl.click();
    const cd = await until(() => {
      const c = st.cooldowns.get(HYPER_SPRINT);
      return c && c.seconds > 0 && c.until > performance.now() ? c : null;
    }, 'real server 80 bd 01 cooldown for Hyper-Sprint', 10000, 60);

    await until(() => wipeEl.dataset.active === '1' && !wipeEl.classList.contains('uia-hidden'), 'CUIWipe active on slot', 3000, 40);

    const iconRect = iconEl.getBoundingClientRect();
    const wipeRect = wipeEl.getBoundingClientRect();
    const rectMatch = Math.abs(iconRect.left - wipeRect.left) <= 1
      && Math.abs(iconRect.top - wipeRect.top) <= 1
      && Math.abs(iconRect.width - wipeRect.width) <= 1
      && Math.abs(iconRect.height - wipeRect.height) <= 1
      && wipeRect.width > 0 && wipeRect.height > 0;
    const btnText = (btnEl.querySelector<HTMLElement>(':scope > .uia-text')?.dataset.src
      ?? btnEl.querySelector<HTMLElement>(':scope > .uia-text')?.textContent ?? '').trim();
    const hasCooldownClass = btnEl.classList.contains('uia-cooldown');

    // 3. Sample smooth rAF sweep over ~1.1s (should produce >= 3 distinct decreasing remainDeg values).
    const samples: { deg: number; bg: string }[] = [];
    for (let k = 0; k < 7; k++) {
      samples.push({ deg: Number(wipeEl.dataset.remainDeg ?? 0), bg: wipeEl.style.background });
      if (k < 6) await sleep(160);
    }
    const distinctDegs = [...new Set(samples.map((s) => s.deg).filter((d) => d > 0))];
    const decreasing = distinctDegs.length >= 3 && distinctDegs[0] > distinctDegs[distinctDegs.length - 1];
    // Chromium CSSOM omits default `from 0deg`, rounds 0.502 (128/255) to 0.5, and expands double-position stops.
    const hasConic = samples.some((s) =>
      /^conic-gradient\(/i.test(s.bg)
      && /rgba\(0,\s*0,\s*0,\s*0\.5\d*\)\s*0deg/i.test(s.bg)
      && /(?:transparent|rgba\(0,\s*0,\s*0,\s*0\))\s+[\d.]+deg/i.test(s.bg));
    const sampleBg = samples.find((s) => s.bg)?.bg ?? '';
    const noDigits = btnText === '';

    // 4. Stepping to another pane hides the wipe; stepping back restores it while still cooling.
    nextBtn?.click();
    steppedPane = true;
    await until(() => wipeEl.dataset.active === '0' && wipeEl.classList.contains('uia-hidden'), 'wipe hidden on empty pane', 3000, 40);
    const otherPaneHidden = wipeEl.dataset.active === '0' && wipeEl.classList.contains('uia-hidden');
    prevBtn?.click();
    steppedPane = false;
    const stillCooling = cd.until - performance.now() > 350;
    let restoredVisible = true;
    if (stillCooling) {
      await until(() => wipeEl.dataset.active === '1' && !wipeEl.classList.contains('uia-hidden'), 'wipe restored on original pane', 3000, 40);
      restoredVisible = wipeEl.dataset.active === '1' && !wipeEl.classList.contains('uia-hidden');
    }

    // 5. Wait for the 5s cooldown to expire naturally and confirm wipe hides cleanly.
    await until(() => wipeEl.dataset.active === '0' && wipeEl.classList.contains('uia-hidden') && !btnEl.classList.contains('uia-cooldown'), 'CUIWipe expired cleanly', 10000, 100);
    const expiredClean = wipeEl.dataset.active === '0' && wipeEl.classList.contains('uia-hidden') && !btnEl.classList.contains('uia-cooldown');

    const pass = before.active === '0' && before.hidden && before.parentIsIcon
      && rectMatch && hasCooldownClass && noDigits && hasConic && decreasing
      && otherPaneHidden && restoredVisible && expiredClean;

    Object.assign(out, {
      ability: HYPER_SPRINT,
      slot: slotNum,
      cooldownSeconds: cd.seconds,
      before,
      rectMatch,
      hasCooldownClass,
      btnText,
      noDigits,
      hasConic,
      sampleBg,
      distinctDegs,
      decreasing,
      otherPaneHidden,
      restoredVisible,
      expiredClean,
      pass,
    });
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message });
  } finally {
    if (steppedPane) {
      try { q('[data-name="Button_ToolBar_Previous"]')?.click(); } catch { /* ignore */ }
    }
    if (loadedHere.length) {
      try { await ab.unload(loadedHere); } catch { /* ignore */ }
    }
  }
  log(`cooldownsweep e2e: ${JSON.stringify(out)}`);
  return out;
}
