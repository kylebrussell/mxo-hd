/**
 * play.html?e2e=forcecombat: the ability bar's Force Combat slot icon (./toolbar-tactics.ts, client.dll 0x621037a0 /
 * 0x625fac28). On world entry: Image_IconStatic_ForceCombat stays hidden, and Image_Icon_ForceCombat draws Self
 * Defense (ability 17, Info/IconID 0x52000038, the two-fighters icon). When Spy Style (1112) is owned, it loads it,
 * switches styles (80 b9 -> server echoes CurCombatExclusiveAbility attribute 39), verifies the icon switches to Spy
 * Style's, and restores Self Defense (and unloads Spy Style if loaded here) so the check is rerunnable.
 */
import type { Hud } from '../index';
import { abilities } from '../../combat/e2e-abilities';
import { DEFAULT_FORCE_COMBAT } from './toolbar-tactics';

export interface ForceCombatE2eOptions { hud: Hud; forceCombat(): number | undefined; log(s: string): void }

const SPY_STYLE = 1112;
/** Prerequisite closure for Spy Style (1112) from data/ability_catalog.json (all seeded on WebRunner). */
const SPY_STYLE_CHAIN = [2, 113, 130, 185, 143, 151, SPY_STYLE];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const el = (name: string) => document.querySelector<HTMLElement>(`[data-name="${name}"]`);
const drawn = (name: string) => { const e = el(name); return !!e && e.getClientRects().length > 0 && !e.closest('.uia-hidden'); };

function look() {
  const icon = el('Image_Icon_ForceCombat');
  const bg = icon ? getComputedStyle(icon).backgroundImage : '';
  return {
    staticDrawn: drawn('Image_IconStatic_ForceCombat'),
    iconDrawn: drawn('Image_Icon_ForceCombat'),
    value: icon?.dataset.forcecombat ?? null,
    image: bg.slice(0, 48),
    imageLen: bg.length,
    fullBg: bg,
  };
}

async function waitFor(pred: () => boolean, what: string, ms = 15000) {
  const t0 = performance.now();
  while (!pred()) {
    if (performance.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
    await sleep(150);
  }
}

export async function forceCombatE2e(o: ForceCombatE2eOptions) {
  const out: Record<string, unknown> = {};
  const st = o.hud.core.state;
  const ab = abilities(o.hud);
  let loadedHere: number[] = [];
  try {
    await waitFor(() => {
      const l = look();
      return !!l.value && /^url\("data:image\/png;/.test(l.fullBg);
    }, 'Force Combat slot icon', 30000);
    const sd = await o.hud.core.data.ability(DEFAULT_FORCE_COMBAT);
    const b = look();
    out.before = { selection: o.forceCombat(), staticDrawn: b.staticDrawn, iconDrawn: b.iconDrawn, value: b.value, image: b.image, matchesSelfDefense: !!sd.icon && b.fullBg === `url("${sd.icon}")` };
    const beforeOk = !b.staticDrawn && b.iconDrawn && b.value === `ability:${DEFAULT_FORCE_COMBAT}` && !!sd.icon && b.fullBg === `url("${sd.icon}")`;

    let switchOk = true;
    await waitFor(() => st.known.length > 0, 'known abilities', 15000);
    const knownSet = new Set(st.known.map((k) => k.id));
    if (SPY_STYLE_CHAIN.every((id) => knownSet.has(id))) {
      const beforeLoaded = new Set([...st.loaded.values()].map((a) => a.id));
      const missing = await ab.load(SPY_STYLE_CHAIN);
      loadedHere = SPY_STYLE_CHAIN.filter((id) => !beforeLoaded.has(id) && [...st.loaded.values()].some((a) => a.id === id));
      out.loadedSpyStyle = { ok: missing.length === 0, added: loadedHere, missing };
      if (missing.length === 0) {
        const spy = await o.hud.core.data.ability(SPY_STYLE);
        o.hud.core.send.cast(SPY_STYLE);
        await waitFor(() => {
          const l = look();
          return l.value === `ability:${SPY_STYLE}` && !!spy.icon && l.fullBg === `url("${spy.icon}")`;
        }, 'Spy Style Force Combat icon', 8000);
        const s = look();
        out.switched = { selection: o.forceCombat(), value: s.value, image: s.image, matchesSpyStyle: !!spy.icon && s.fullBg === `url("${spy.icon}")`, distinctFromSelfDefense: s.fullBg !== b.fullBg };

        o.hud.core.send.cast(DEFAULT_FORCE_COMBAT);
        await waitFor(() => {
          const l = look();
          return l.value === `ability:${DEFAULT_FORCE_COMBAT}` && !!sd.icon && l.fullBg === `url("${sd.icon}")`;
        }, 'Self Defense Force Combat icon restored', 8000);
        const r = look();
        out.restored = { selection: o.forceCombat(), value: r.value, matchesSelfDefense: !!sd.icon && r.fullBg === `url("${sd.icon}")` };
        switchOk = !s.staticDrawn && s.iconDrawn && !!spy.icon && s.fullBg === `url("${spy.icon}")` && s.fullBg !== b.fullBg
          && r.value === `ability:${DEFAULT_FORCE_COMBAT}` && r.fullBg === `url("${sd.icon}")`;
      } else {
        out.switched = { skipped: `could not load Spy Style chain (${missing.join(',')})` };
      }
    } else {
      out.switched = { skipped: 'character does not know Spy Style (1112) chain' };
    }
    out.pass = beforeOk && switchOk;
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message });
  } finally {
    if (loadedHere.length) await ab.unload([...loadedHere].reverse()).catch(() => undefined);
  }
  o.log(`forcecombat e2e: ${JSON.stringify(out)}`);
  return out;
}
