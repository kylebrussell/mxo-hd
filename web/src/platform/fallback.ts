/**
 * Boot checks and fallbacks (docs/INPUT.md, "Platform"): what the page shows when the browser can't run the client,
 * instead of a blank canvas.
 *
 *   const gpu = await checkWebGPU();          // { ok } or { ok: false, reason, detail }
 *   if (!gpu.ok) showFatal(webgpuMessage(gpu));
 *
 * `?webgpu=0` pretends WebGPU is missing (to see the message on a browser that has it).
 */

export type GpuCheck = { ok: true; adapter: string; bc: boolean } | { ok: false; reason: 'no-api' | 'no-adapter' | 'error'; detail: string };

export async function checkWebGPU(params = new URLSearchParams(typeof location !== 'undefined' ? location.search : '')): Promise<GpuCheck> {
  if (params.get('webgpu') === '0') return { ok: false, reason: 'no-api', detail: '?webgpu=0 (simulated)' };
  const gpu = (typeof navigator !== 'undefined' ? navigator.gpu : undefined) as GPU | undefined;
  if (!gpu) return { ok: false, reason: 'no-api', detail: typeof isSecureContext !== 'undefined' && !isSecureContext ? 'not a secure context (use https or localhost)' : 'navigator.gpu is undefined' };
  try {
    const a = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!a) return { ok: false, reason: 'no-adapter', detail: 'requestAdapter() returned null' };
    const info = (a as any).info ?? {};
    return { ok: true, adapter: [info.vendor, info.architecture, info.description].filter(Boolean).join(' ') || 'WebGPU adapter', bc: a.features.has('texture-compression-bc') };
  } catch (e) {
    return { ok: false, reason: 'error', detail: (e as Error).message };
  }
}

export interface FatalMessage { title: string; body: string[]; detail?: string; actions?: { label: string; href: string }[] }

export function webgpuMessage(c: Extract<GpuCheck, { ok: false }>): FatalMessage {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const firefox = /Firefox\//.test(ua), safari = /Safari\//.test(ua) && !/Chrome|Chromium|Edg\//.test(ua);
  const body = c.reason === 'no-adapter'
    ? ['This browser supports WebGPU, but it found no usable graphics adapter.',
      'Update the graphics driver, make sure hardware acceleration is on in the browser settings, and check that the GPU isn\'t blocklisted (chrome://gpu).']
    : ['The Matrix Online client draws the world with WebGPU, and this browser doesn\'t offer it.',
      firefox ? 'Firefox: use a version with WebGPU enabled (Firefox 141 or later on Windows), or a Chromium browser.'
        : safari ? 'Safari: use Safari 26 or later, or a Chromium browser.'
          : 'Use a current Chrome, Edge or another Chromium browser (version 113 or later), on a desktop or a recent Android phone.'];
  body.push('Nothing was loaded: your install stays where it is.');
  return { title: c.reason === 'no-adapter' ? 'No graphics adapter for WebGPU' : 'WebGPU is not available', body, detail: c.detail,
    actions: [{ label: 'WebGPU browser support', href: 'https://caniuse.com/webgpu' }] };
}

const CSS = `
.mxo-fatal { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; background: radial-gradient(#0c1c11, #020604 70%);
  color: #cfe8d0; font: 14px/1.5 Tahoma, Verdana, ui-sans-serif, sans-serif; padding: 16px; box-sizing: border-box; }
.mxo-fatal .box { max-width: 560px; border: 1px solid #2f6b3c; border-radius: 4px; background: rgba(4,14,8,.92); box-shadow: 0 0 24px rgba(0,255,80,.08); }
.mxo-fatal h1 { margin: 0; padding: 8px 12px; font-size: 13px; letter-spacing: .1em; text-transform: uppercase; color: #8fe39b; background: linear-gradient(#123a1c, #0a2411);
  border-bottom: 1px solid #2f6b3c; font-weight: normal; }
.mxo-fatal p { margin: 10px 14px; }
.mxo-fatal code { color: #9fc; font-size: 12px; }
.mxo-fatal a { color: #8fe39b; }
`;

/** A full-page message over everything (the canvas stays, empty, underneath). */
export function showFatal(m: FatalMessage): HTMLElement {
  if (!document.getElementById('mxo-fatal-css')) {
    const st = document.createElement('style'); st.id = 'mxo-fatal-css'; st.textContent = CSS; document.head.append(st);
  }
  document.querySelector('.mxo-fatal')?.remove();
  const root = document.createElement('div');
  root.className = 'mxo-fatal';
  root.setAttribute('role', 'alert');
  const box = document.createElement('div'); box.className = 'box';
  const h = document.createElement('h1'); h.textContent = m.title;
  box.append(h);
  for (const t of m.body) { const p = document.createElement('p'); p.textContent = t; box.append(p); }
  if (m.detail) { const p = document.createElement('p'); const c = document.createElement('code'); c.textContent = m.detail; p.append('Detail: ', c); box.append(p); }
  if (m.actions?.length) {
    const p = document.createElement('p');
    for (const a of m.actions) { const l = document.createElement('a'); l.href = a.href; l.textContent = a.label; l.target = '_blank'; l.rel = 'noopener'; p.append(l, ' '); }
    box.append(p);
  }
  root.append(box);
  document.body.append(root);
  return root;
}
