/**
 * The startup splash, in place of the client's Bink videos (docs/INPUT.md, "Bink video").
 *
 * The 7.6005 client plays five Bink files at startup, from client.dll's Splash0..Splash4 config values (wbie.bik,
 * sega.bik, Bumper_800_600.bik, SOESplash.bik, ati.bik under resource/Bink, EnableSplash = 0 turns them off, and
 * SplashDelayN is how long each must play before it can be skipped). Bink has no browser decoder, and these are
 * publisher and vendor logo reels, so the browser client shows one skippable title card instead. Behind the title it
 * shows one of the client's own cinematic stills (resource/cinematics/cin<N>_<M>.jpg, 600×414 JPEGs that the browser
 * decodes natively), read from the player's install at runtime. Nothing is bundled.
 *
 *   await showSplash({ install: () => fs });   // resolves when skipped or after `ms`
 *
 * Skipped with any key, click, tap or gamepad button. Off with `?splash=0`, during scripted runs (?e2e, ?auto, ?walk),
 * or for good with setSplashEnabled(false) (saved per browser, like the original's EnableSplash).
 */
import type { InstallFS } from '../vfs';

const KEY = 'mxo.splash';
export function splashEnabled(params = new URLSearchParams(location.search)): boolean {
  if (params.get('splash') === '0' || params.has('e2e') || params.has('auto') || params.has('walk')) return false;
  if (params.get('splash') === '1') return true;
  try { return localStorage.getItem(KEY) !== 'off'; } catch { return true; }
}
export function setSplashEnabled(on: boolean): void { try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch { /* private mode */ } }

/** The client's cinematic stills that exist in the 7.6005 install (cin1-12, three each except cin12). */
export const CINEMATIC_STILLS = Array.from({ length: 12 }, (_, i) => i + 1).flatMap((n) => (n === 12 ? [1] : [1, 2, 3]).map((m) => `resource/cinematics/cin${n}_${m}.jpg`));

const CSS = `
.mxo-splash { position: fixed; inset: 0; z-index: 900; background: #000; color: #cfe8d0; display: flex; align-items: center; justify-content: center;
  font: 13px/1.4 Tahoma, Verdana, ui-sans-serif, sans-serif; cursor: pointer; opacity: 1; transition: opacity .45s; user-select: none; }
.mxo-splash.out { opacity: 0; pointer-events: none; }
.mxo-splash .still { position: absolute; inset: 0; background: center / cover no-repeat; opacity: 0; transition: opacity 1.2s; filter: saturate(.75) brightness(.55); }
.mxo-splash .still.in { opacity: 1; }
.mxo-splash .rain { position: absolute; inset: 0; background: repeating-linear-gradient(90deg, rgba(0,255,90,.05) 0 1px, transparent 1px 14px); mix-blend-mode: screen; }
.mxo-splash .card { position: relative; text-align: center; padding: 0 16px; }
.mxo-splash .title { font: 600 clamp(26px, 6vw, 58px)/1.05 "Franklin Gothic Medium", "Arial Narrow", Arial, sans-serif; letter-spacing: .18em; color: #b8ffc4;
  text-shadow: 0 0 18px rgba(60,255,120,.45), 0 0 2px #000; }
.mxo-splash .sub { margin-top: 10px; letter-spacing: .3em; text-transform: uppercase; font-size: 11px; color: #8fe39b; }
.mxo-splash .skip { position: absolute; right: 16px; bottom: 14px; font-size: 11px; color: rgba(207,232,208,.7); }
.mxo-splash .note { position: absolute; left: 16px; bottom: 14px; font-size: 10px; color: rgba(207,232,208,.45); max-width: 60vw; }
`;

export interface SplashOptions {
  /** The install, when open (a still is shown once it is). */
  install?: () => InstallFS | undefined;
  /** Shown at most this long (the original's longest logo reel is about 10 s; a title card needs less). */
  ms?: number;
  /** Seconds before it can be skipped (the original's SplashDelay); default 0. */
  minMs?: number;
}

export interface SplashResult { skipped: boolean; still: string | null; ms: number }

export function showSplash(o: SplashOptions = {}): Promise<SplashResult> {
  if (!document.getElementById('mxo-splash-css')) {
    const st = document.createElement('style'); st.id = 'mxo-splash-css'; st.textContent = CSS; document.head.append(st);
  }
  const t0 = performance.now();
  const root = document.createElement('div');
  root.className = 'mxo-splash';
  root.setAttribute('role', 'dialog'); root.setAttribute('aria-label', 'Title');
  const still = document.createElement('div'); still.className = 'still';
  const rain = document.createElement('div'); rain.className = 'rain';
  const card = document.createElement('div'); card.className = 'card';
  card.innerHTML = '<div class="title">THE MATRIX ONLINE</div><div class="sub">browser client</div>';
  const skip = document.createElement('div'); skip.className = 'skip'; skip.textContent = 'Press any key, click, tap or press a gamepad button to continue';
  const note = document.createElement('div'); note.className = 'note'; note.textContent = 'The original splash videos are Bink, which browsers cannot play; this card stands in for them.';
  root.append(still, rain, card, skip, note);
  document.body.append(root);

  let shown: string | null = null, url: string | null = null, done = false;
  return new Promise<SplashResult>((resolve) => {
    let poll = 0, stillTry = 0;
    const finish = (skipped: boolean) => {
      if (done || performance.now() - t0 < (o.minMs ?? 0)) return;
      done = true;
      cancelAnimationFrame(poll); clearInterval(stillTry); clearTimeout(timer);
      removeEventListener('keydown', onKey, true); root.removeEventListener('pointerdown', onPointer);
      root.classList.add('out');
      setTimeout(() => { root.remove(); if (url) URL.revokeObjectURL(url); }, 500);
      resolve({ skipped, still: shown, ms: Math.round(performance.now() - t0) });
    };
    const onKey = (e: KeyboardEvent) => { e.preventDefault(); e.stopImmediatePropagation(); finish(true); };
    const onPointer = (e: PointerEvent) => { e.preventDefault(); finish(true); };
    addEventListener('keydown', onKey, true);
    root.addEventListener('pointerdown', onPointer);
    const timer = setTimeout(() => finish(false), o.ms ?? 6000);
    // Any gamepad button (a pad only reports after a press, so this is also the first press).
    const pads = () => { try { return navigator.getGamepads?.() ?? []; } catch { return []; } };
    const base = new Set<string>();
    for (const g of pads()) if (g) g.buttons.forEach((b, i) => { if (b.pressed) base.add(`${g.index}:${i}`); });
    const tick = () => {
      for (const g of pads()) if (g) for (let i = 0; i < g.buttons.length; i++) if (g.buttons[i].pressed && !base.has(`${g.index}:${i}`)) { finish(true); return; }
      poll = requestAnimationFrame(tick);
    };
    poll = requestAnimationFrame(tick);
    // A still from the install, once it is open.
    const tryStill = async () => {
      const fs = o.install?.();
      if (!fs || shown || done) return;
      clearInterval(stillTry);
      const order = [...CINEMATIC_STILLS].sort(() => Math.random() - 0.5);
      for (const p of order.slice(0, 6)) {
        try {
          const src = await fs.open(p);
          const bytes = await src.read(0, src.size);
          if (done) return;
          url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/jpeg' }));
          still.style.backgroundImage = `url("${url}")`;
          still.classList.add('in');
          shown = p;
          return;
        } catch { /* not in this install: try another */ }
      }
    };
    stillTry = window.setInterval(() => void tryStill(), 150);
    void tryStill();
  });
}
