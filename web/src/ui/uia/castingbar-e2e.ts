/**
 * play.html?e2e=castingbar: stock Casting.uia cast bar and 80 ad cast interrupt (./casting-bar.ts; client.dll
 * viewcasting.cpp 0x6205eb10..0x6205ed21, 0x62175aeb, 0x62175b1c..0x62175ba2).
 *
 *  1. Real server `80 ac` cast lifecycle (Boost Health pill 2407 -> ability 187, 1.0s cast):
 *     - Casting phase: `Casting_BG` visible (`data-phase="casting"`), `Casting_Bar` tinted yellow (`#ffff00`),
 *       `Casting_Text` shows `"Boost Health"` alone (no seconds suffix), bar width increases smoothly over rAF
 *       across >= 3 distinct intermediate widths.
 *     - Success hold + fade: transitions to green (`#00ff00`) at 100% (`data-phase="success"`), then fades
 *       opacity smoothly (`0 < opacity < 1`, `data-phase="fading"`), and hides automatically.
 *  2. Stock `80 ad` cast interrupt lifecycle (reason 1 = movement):
 *     - Switches `Casting_Text` to `"Interrupted"` (`0x5a00002a`), fills `Casting_Bar` to 100% tinted red
 *       (`#ff0000`, `data-phase="interrupted"`), posts `"You move and interrupt your Ability."` (`0x600000e8`)
 *       to System chat, fades smoothly, and hides automatically.
 */
import type { Hud } from '../index';
import { itemCastRecord } from '../../net/items';

export interface CastingBarE2eOptions {
  hud: Hud;
  log(s: string): void;
}

const PILL = 2407;
const PILL_ABILITY = 187;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s);

async function until<T>(f: () => T | null | undefined | false, what: string, ms = 15000, step = 60): Promise<T> {
  const end = performance.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v as T;
    if (performance.now() > end) throw new Error('timed out waiting for ' + what);
    await sleep(step);
  }
}

interface Sample {
  visible: boolean;
  phase: string;
  color: string;
  tinted: string;
  widthPct: number;
  text: string;
  opacity: number;
}

function readCasting(): Sample {
  const bg = q<HTMLElement>('[data-name="Casting_BG"]');
  const root = bg?.closest<HTMLElement>('.uia-view');
  const fill = q<HTMLElement>('[data-name="Casting_Bar"] > .uia-fill');
  const textEl = q<HTMLElement>('[data-name="Casting_Text"] .uia-text');
  const visible = !!root && !root.classList.contains('uia-hidden');
  const widthPct = fill ? parseFloat(fill.style.width || '0') : 0;
  const text = (textEl?.dataset.src ?? textEl?.textContent ?? '').trim();
  const opacity = root ? parseFloat(root.style.opacity || '1') : 0;
  return {
    visible,
    phase: bg?.dataset.phase ?? '',
    color: fill?.dataset.color ?? '',
    tinted: fill?.dataset.tinted ?? '',
    widthPct: Math.round(widthPct * 10) / 10,
    text,
    opacity: Math.round(opacity * 1000) / 1000,
  };
}

export async function castingBarE2e(o: CastingBarE2eOptions) {
  const { hud, log } = o, st = hud.state;
  const out: Record<string, unknown> = {};
  try {
    await until(() => !!q('[data-name="Casting_BG"]') && st.known.length > 0, 'Casting.uia mounted', 25000);

    // Wait for any lingering 187 recast cooldown (30s) if this character cast recently.
    const existingCd = st.cooldowns.get(PILL_ABILITY);
    if (existingCd && existingCd.until > performance.now()) {
      await until(() => {
        const c = st.cooldowns.get(PILL_ABILITY);
        return !c || c.until <= performance.now();
      }, 'prior pill cooldown to clear', 35000, 150);
    }

    // 1. Trigger a real server 80 ac (1.0s cast) via Boost Health pill (2407 -> ability 187).
    const findPill = () => [...st.inventory.values()].find((i) => i.goid === PILL);
    if (!findPill()) {
      hud.send.chat(`?additem ${PILL}`);
      await until(() => findPill(), `pill ${PILL} in bag`, 10000, 100);
    }
    const pill = findPill()!;
    const castBefore = st.casting?.at ?? 0;
    hud.core.client.rpc(itemCastRecord(PILL_ABILITY, pill.slot));
    await until(() => !!st.casting && st.casting.id === PILL_ABILITY && st.casting.at > castBefore, 'real server 80 ac for Boost Health', 10000, 25);

    // Poll every 40ms across the 1.0s cast + 0.3s green hold + 1.0s fade + auto-hide (~2.8s max).
    const castSamples: Sample[] = [];
    const endPoll = performance.now() + 3400;
    while (performance.now() < endPoll) {
      const s = readCasting();
      castSamples.push(s);
      if (!s.visible && castSamples.some((x) => x.phase === 'fading' || x.phase === 'success')) break;
      await sleep(40);
    }

    const castingPhase = castSamples.filter((s) => s.visible && s.phase === 'casting');
    const successPhase = castSamples.filter((s) => s.visible && s.phase === 'success');
    const fadePhase = castSamples.filter((s) => s.visible && s.phase === 'fading');
    const distinctWidths = [...new Set(castingPhase.map((s) => s.widthPct).filter((w) => w > 0 && w < 100))];
    const smoothIncreasing = distinctWidths.length >= 3 && distinctWidths[0] < distinctWidths[distinctWidths.length - 1];
    const castYellow = castingPhase.length > 0 && castingPhase.every((s) => s.color === '#ffff00' && s.tinted === '#ffff00');
    const castTextClean = castingPhase.length > 0 && castingPhase.every((s) => s.text === 'Boost Health');
    const successGreen = successPhase.some((s) => s.color === '#00ff00' && s.tinted === '#00ff00' && s.widthPct >= 99.9 && s.opacity >= 0.99);
    const fadeGreen = fadePhase.some((s) => s.color === '#00ff00' && s.opacity > 0.05 && s.opacity < 0.95);
    const hiddenAfterCast = !readCasting().visible;

    // 2. Wire-exact 80 ad cast interrupt (reason 1 = movement): verifies InterruptCast red hold/fade + System line.
    const chatBefore = st.chat.length;
    const acBytes = new Uint8Array(18);
    acBytes[0] = 0x80; acBytes[1] = 0xac;
    new DataView(acBytes.buffer).setUint16(2, PILL_ABILITY, true);
    new DataView(acBytes.buffer).setFloat32(14, 2.0, true);
    st.onRpc(acBytes, performance.now());
    await sleep(120);
    st.onRpc(new Uint8Array([0x80, 0xad, PILL_ABILITY, 0, 0, 0, 1]), performance.now());

    const intSamples: Sample[] = [];
    const endInt = performance.now() + 2000;
    while (performance.now() < endInt) {
      const s = readCasting();
      intSamples.push(s);
      if (!s.visible && intSamples.some((x) => x.phase === 'interrupted' || x.phase === 'fading')) break;
      await sleep(40);
    }

    const intHold = intSamples.filter((s) => s.visible && s.phase === 'interrupted');
    const intFade = intSamples.filter((s) => s.visible && s.phase === 'fading');
    const intRed = intHold.some((s) => s.color === '#ff0000' && s.tinted === '#ff0000' && s.widthPct >= 99.9 && s.text === 'Interrupted');
    const intFaded = intFade.some((s) => s.color === '#ff0000' && s.text === 'Interrupted' && s.opacity > 0.05 && s.opacity < 0.95);
    const hiddenAfterInt = !readCasting().visible;
    const intChatLine = st.chat.slice(chatBefore).some((c) => c.line.text === 'You move and interrupt your Ability.');

    const pass = smoothIncreasing && castYellow && castTextClean && successGreen && fadeGreen && hiddenAfterCast
      && intRed && intFaded && hiddenAfterInt && intChatLine;

    Object.assign(out, {
      cast: {
        distinctWidths: distinctWidths.slice(0, 10),
        smoothIncreasing,
        castYellow,
        castTextClean,
        successGreen,
        fadeGreen,
        hiddenAfterCast,
      },
      interrupt: {
        intRed,
        intFaded,
        hiddenAfterInt,
        intChatLine,
      },
      pass,
    });
  } catch (e) {
    Object.assign(out, { pass: false, error: (e as Error).message });
  }
  log(`castingbar e2e: ${JSON.stringify(out)}`);
  return out;
}
