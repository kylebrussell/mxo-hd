/**
 * play.html?e2e=buffbar: stock BuffsHud.uia self buff bar (./buff-hud.ts; client.dll ViewBuffsHud::Setup 0x6205e96f,
 * AddItem 0x6205e4d0, CUIWipe mode 1 UpdateCoverQuads 0x6243a620, tooltip 0x621edcb0 / 0x621eb940).
 *
 * Verifies both an untimed toggle buff (Hyper-Sprint, ability 184) and a timed pill buff (Boost Health, pill 2407 /
 * ability 187, 600s):
 *  1. Untimed buff (Hyper-Sprint 184):
 *     - Renders in `.mxo-cp.buffs` as a 32x32 design-size icon with art, no green/red CSS border or border-radius,
 *       and no countdown text (`span`).
 *     - `.uia-buff-wipe` child is hidden (`data-active="0"`, `.uia-hidden`) because Hyper-Sprint is untimed.
 *     - Tooltip starts with "Hyper-Sprint", contains "Upgrades:" and resolved stat names ("Movement Speed (+15%)",
 *       "Sneak Movement (+15%)"), and contains no raw `stat <id>` debug lines.
 *     - Toggling Hyper-Sprint off removes `.buff[data-ability="184"]` cleanly.
 *  2. Timed buff (Boost Health 187 via pill 2407):
 *     - Renders as a 32x32 icon with art, no border/radius, and no countdown digits.
 *     - `.uia-buff-wipe` child is visible (`data-active="1"`, covering the icon rect) with Chromium's conic-gradient
 *       cover sweep (`transparent 0deg ... rgba(0, 0, 0, 0.5...) ... 360deg`).
 *     - Over ~2.4s, `data-clear-deg` advances smoothly downward across >= 3 distinct decreasing values.
 *     - Tooltip starts with "Boost Health", contains "Upgrades:", includes `: 600secs`, and has no raw `stat <id>`.
 *  3. Restores Hyper-Sprint loadout if loaded here so the check is cleanly rerunnable.
 */
import type { Hud } from '../index';
import { isAbilityDescriptor, itemCastRecord } from '../../net/items';
import { abilities } from '../../combat/e2e-abilities';

export interface BuffBarE2eOptions {
  hud: Hud;
  log(s: string): void;
  combat?: { activeBuffs(): { ability: number }[] } | null;
}

const AWAKENED = 2;
const HYPER_SPRINT = 184;
const PILL = 2407;
const PILL_ABILITY = 187;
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

function iconVisualChecks(el: HTMLElement) {
  const cs = getComputedStyle(el);
  const rect = el.getBoundingClientRect();
  const hasArt = !!el.style.backgroundImage;
  const noBorder = parseFloat(cs.borderTopWidth) === 0 && parseFloat(cs.borderLeftWidth) === 0;
  const noRadius = parseFloat(cs.borderTopLeftRadius) === 0;
  const noDigits = (el.textContent ?? '').trim() === '';
  const square = rect.width > 0 && Math.abs(rect.width - rect.height) <= 1;
  return { hasArt, noBorder, noRadius, noDigits, square, width: Math.round(rect.width * 10) / 10, height: Math.round(rect.height * 10) / 10 };
}

export async function buffBarE2e(o: BuffBarE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const out: Record<string, unknown> = {};
  const ab = abilities(hud);
  let loadedHere: number[] = [];
  let sprintToggledOn = false;
  try {
    await until(() => !!q('[data-name="Button_Item1"]') && st.known.length > 0, 'ToolBar and known abilities', 25000);
    const owned = () => st.known.some((k) => k.id === HYPER_SPRINT && isAbilityDescriptor(k.descriptor));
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
    await until(() => st.self.is >= 25, 'Inner Strength >= 25', 15000, 150);
    const existingCd = st.cooldowns.get(HYPER_SPRINT);
    if (existingCd && existingCd.until > performance.now()) {
      await until(() => {
        const c = st.cooldowns.get(HYPER_SPRINT);
        return !c || c.until <= performance.now();
      }, 'prior Hyper-Sprint cooldown to clear', 12000, 150);
    }

    // 1. Untimed toggle buff: Hyper-Sprint (184).
    hud.send.target(null);
    const hasSprint = () => !!o.combat?.activeBuffs().some((b) => b.ability === HYPER_SPRINT);
    if (!hasSprint()) {
      hud.send.cast(HYPER_SPRINT);
      sprintToggledOn = true;
      await until(hasSprint, 'Hyper-Sprint active buff', 10000, 80);
    }
    const sprintEl = await until(
      () => q<HTMLElement>(`.mxo-cp.buffs .buff[data-ability="${HYPER_SPRINT}"]`),
      'Hyper-Sprint icon in BuffsHud', 8000, 60,
    );
    await until(
      () => !!sprintEl.style.backgroundImage && sprintEl.title.includes('Upgrades:') && sprintEl.title.includes('Movement Speed (+15%)'),
      'Hyper-Sprint icon art and resolved stock tooltip', 8000, 80,
    );
    const sprintWipe = sprintEl.querySelector<HTMLElement>(':scope > .uia-buff-wipe');
    const sprintChecks = {
      ...iconVisualChecks(sprintEl),
      wipeHidden: !!sprintWipe && sprintWipe.dataset.active === '0' && sprintWipe.classList.contains('uia-hidden'),
      title: sprintEl.title,
      titleStock: sprintEl.title.startsWith('Hyper-Sprint\n')
        && sprintEl.title.includes('Upgrades:')
        && sprintEl.title.includes('Movement Speed (+15%)')
        && sprintEl.title.includes('Sneak Movement (+15%)')
        && !/\bstat \d+/i.test(sprintEl.title),
    };

    // Toggle Hyper-Sprint off (respecting server's 0.5s DuplicateAbilityWindowSeconds) and verify icon clears.
    await sleep(650);
    hud.send.cast(HYPER_SPRINT);
    sprintToggledOn = false;
    await until(() => !q(`.mxo-cp.buffs .buff[data-ability="${HYPER_SPRINT}"]`), 'Hyper-Sprint icon removed on toggle-off', 8000, 80);
    const sprintCleared = !q(`.mxo-cp.buffs .buff[data-ability="${HYPER_SPRINT}"]`);

    // 2. Timed buff: Boost Health pill (2407 -> ability 187, 600s).
    const existingPill = () => [...st.inventory.values()].find((i) => i.goid === PILL);
    if (!existingPill()) {
      hud.send.chat(`?additem ${PILL}`);
      await until(() => existingPill(), `pill ${PILL} in inventory`, 10000, 100);
    }
    const pillItem = existingPill()!;
    const hasPillBuff = () => !!o.combat?.activeBuffs().some((b) => b.ability === PILL_ABILITY);
    if (!hasPillBuff()) {
      hud.core.client.rpc(itemCastRecord(PILL_ABILITY, pillItem.slot));
      await until(hasPillBuff, `pill buff (ability ${PILL_ABILITY})`, 10000, 80);
    }
    const pillEl = await until(
      () => q<HTMLElement>(`.mxo-cp.buffs .buff[data-ability="${PILL_ABILITY}"]`),
      `pill icon in BuffsHud`, 8000, 60,
    );
    await until(
      () => !!pillEl.style.backgroundImage && pillEl.title.includes('Upgrades:') && pillEl.title.includes('secs'),
      'Boost Health icon art and resolved stock tooltip', 8000, 80,
    );
    const pillWipe = await until(
      () => {
        const w = pillEl.querySelector<HTMLElement>(':scope > .uia-buff-wipe');
        return w && w.dataset.active === '1' && !w.classList.contains('uia-hidden') ? w : null;
      },
      'Boost Health CUIWipe active', 5000, 50,
    );

    // Wait >= 600ms so clearDeg drops below 360 and Chromium paints a conic-gradient, then sample 5 steps over ~2.0s.
    await sleep(600);
    const samples: { deg: number; bg: string }[] = [];
    for (let k = 0; k < 6; k++) {
      samples.push({ deg: Number(pillWipe.dataset.clearDeg ?? 360), bg: pillWipe.style.background });
      if (k < 5) await sleep(460);
    }
    const distinctDegs = [...new Set(samples.map((s) => s.deg).filter((d) => d > 0 && d < 360))];
    const decreasing = distinctDegs.length >= 3 && distinctDegs[0] > distinctDegs[distinctDegs.length - 1];
    const hasCoverConic = samples.some((s) =>
      /^conic-gradient\(/i.test(s.bg)
      && /(?:transparent|rgba\(0,\s*0,\s*0,\s*0\))\s*0deg/i.test(s.bg)
      && /rgba\(0,\s*0,\s*0,\s*0\.5\d*\)\s+[\d.]+deg/i.test(s.bg));
    const sampleBg = samples.find((s) => /^conic-gradient\(/i.test(s.bg))?.bg ?? samples[0]?.bg ?? '';

    const iconRect = pillEl.getBoundingClientRect();
    const wipeRect = pillWipe.getBoundingClientRect();
    const wipeRectMatch = Math.abs(iconRect.left - wipeRect.left) <= 1
      && Math.abs(iconRect.top - wipeRect.top) <= 1
      && Math.abs(iconRect.width - wipeRect.width) <= 1
      && Math.abs(iconRect.height - wipeRect.height) <= 1
      && wipeRect.width > 0 && wipeRect.height > 0;

    const pillChecks = {
      ...iconVisualChecks(pillEl),
      wipeRectMatch,
      hasCoverConic,
      sampleBg,
      distinctDegs,
      decreasing,
      title: pillEl.title,
      titleStock: pillEl.title.startsWith('Boost Health\n')
        && pillEl.title.includes('Upgrades:')
        && /:\s*\d+(?:\.\d+)?secs/.test(pillEl.title)
        && !/\bstat \d+/i.test(pillEl.title),
    };

    // Container width check: 10 x 32px design-space width (320px).
    const buffsEl = q<HTMLElement>('.mxo-cp.buffs');
    const buffsWidth = buffsEl ? parseFloat(getComputedStyle(buffsEl).width) : 0;
    const containerStock = Math.abs(buffsWidth - 320) <= 1;

    const pass = containerStock
      && sprintChecks.hasArt && sprintChecks.noBorder && sprintChecks.noRadius && sprintChecks.noDigits
      && sprintChecks.square && sprintChecks.wipeHidden && sprintChecks.titleStock && sprintCleared
      && pillChecks.hasArt && pillChecks.noBorder && pillChecks.noRadius && pillChecks.noDigits
      && pillChecks.square && pillChecks.wipeRectMatch && pillChecks.hasCoverConic
      && pillChecks.decreasing && pillChecks.titleStock;

    Object.assign(out, { containerStock, buffsWidth, sprint: sprintChecks, sprintCleared, pill: pillChecks, pass });
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message });
  } finally {
    if (sprintToggledOn) {
      try { await sleep(650); hud.send.cast(HYPER_SPRINT); } catch { /* ignore */ }
    }
    if (loadedHere.length) {
      try { await ab.unload(loadedHere); } catch { /* ignore */ }
    }
  }
  log(`buffbar e2e: ${JSON.stringify(out)}`);
  return out;
}
