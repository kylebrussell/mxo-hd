/**
 * Evidence screenshots of the whole page for the mission e2e: the 3D frame with the .uia HUD over it.
 *
 * play.ts's `snap` saves the WebGPU canvas only, and the mission windows are DOM. This paints the visible DOM onto a
 * 2D canvas over the frame: background colours and images (the HUD's sprites, with their background size and
 * position), <canvas> elements (the client's bitmap-font text), <img>, and plain text, in DOM order with siblings
 * sorted by z-index, clipped by `overflow` and faded by opacity. Good enough for a screenshot; not a general renderer
 * (no transforms beyond what bounding boxes show, no borders, shadows or gradients).
 *
 * Dev/e2e only: the JPEG goes to the vite evidence route (MXO_EVIDENCE_DIR, outside the repo).
 */

const images = new Map<string, Promise<HTMLImageElement | null>>();
function image(url: string): Promise<HTMLImageElement | null> {
  let p = images.get(url);
  if (!p) {
    p = new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = url; });
    images.set(url, p);
    if (images.size > 400) images.delete(images.keys().next().value!);
  }
  return p;
}

const px = (v: string, of: number) => (v.endsWith('%') ? (parseFloat(v) / 100) * of : parseFloat(v) || 0);
const transparent = (c: string) => !c || c === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(c);

/** The first background layer's drawn size and offset inside a box of w × h. */
export function backgroundBox(size: string, pos: string, w: number, h: number, iw: number, ih: number): { x: number; y: number; w: number; h: number } {
  let bw = iw, bh = ih;
  const s = size.split(',')[0].trim();
  if (s === 'cover' || s === 'contain') {
    const k = s === 'cover' ? Math.max(w / iw, h / ih) : Math.min(w / iw, h / ih);
    bw = iw * k; bh = ih * k;
  } else if (s && s !== 'auto' && s !== 'auto auto') {
    const [a, b = 'auto'] = s.split(/\s+/);
    bw = a === 'auto' ? NaN : px(a, w);
    bh = b === 'auto' ? NaN : px(b, h);
    if (Number.isNaN(bw)) bw = Number.isNaN(bh) ? iw : (iw * bh) / ih;
    if (Number.isNaN(bh)) bh = (ih * bw) / iw;
  }
  const [px0 = '0', py0 = '0'] = pos.split(',')[0].trim().split(/\s+/);
  const off = (v: string, room: number) => (v.endsWith('%') ? (parseFloat(v) / 100) * room : v === 'left' || v === 'top' ? 0 : v === 'right' || v === 'bottom' ? room : v === 'center' ? room / 2 : parseFloat(v) || 0);
  return { x: off(px0, w - bw), y: off(py0, h - bh), w: bw, h: bh };
}

interface Scene { el: Element | null; frame: CanvasImageSource | null; skip: Set<Element> }

async function paint(g: CanvasRenderingContext2D, el: Element, alpha: number, sc: Scene): Promise<void> {
  if (sc.skip.has(el)) return;
  if (el === sc.el) {
    // The 3D view, in its place in the paint order (the page's own backgrounds lie under it).
    if (sc.frame) { const r = el.getBoundingClientRect(); g.drawImage(sc.frame, r.x, r.y, r.width, r.height); }
    return;
  }
  const cs = getComputedStyle(el);
  if (cs.display === 'none') return;
  const a = alpha * (parseFloat(cs.opacity) || (cs.opacity === '0' ? 0 : 1));
  if (a <= 0.01) return;
  if ((el as HTMLElement).classList?.contains('uia-sr')) return;
  const r = el.getBoundingClientRect();
  const shown = cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
  g.save();
  g.globalAlpha = a;
  if (shown) {
    if (!transparent(cs.backgroundColor)) { g.fillStyle = cs.backgroundColor; g.fillRect(r.x, r.y, r.width, r.height); }
    const m = /url\("?([^")]+)"?\)/.exec(cs.backgroundImage);
    if (m) {
      const img = await image(m[1]);
      if (img && img.naturalWidth) {
        const b = backgroundBox(cs.backgroundSize, cs.backgroundPosition, r.width, r.height, img.naturalWidth, img.naturalHeight);
        g.save(); g.beginPath(); g.rect(r.x, r.y, r.width, r.height); g.clip();
        g.drawImage(img, r.x + b.x, r.y + b.y, b.w, b.h);
        g.restore();
      }
    }
    if (el instanceof HTMLCanvasElement && el.width && el.height) { try { g.drawImage(el, r.x, r.y, r.width, r.height); } catch { /* a WebGPU canvas */ } }
    if (el instanceof HTMLImageElement && el.complete && el.naturalWidth) g.drawImage(el, r.x, r.y, r.width, r.height);
  }
  if (cs.overflow !== 'visible' && cs.overflow !== '' && r.width > 0) { g.beginPath(); g.rect(r.x, r.y, r.width, r.height); g.clip(); }
  // Text directly inside this element, word by word where the layout put it.
  if (shown && !transparent(cs.color)) {
    g.fillStyle = cs.color;
    g.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    g.textBaseline = 'alphabetic';
    for (const n of el.childNodes) {
      if (n.nodeType !== Node.TEXT_NODE || !n.textContent?.trim()) continue;
      const t = n.textContent;
      const range = document.createRange();
      for (const w of t.matchAll(/\S+/g)) {
        range.setStart(n, w.index!); range.setEnd(n, w.index! + w[0].length);
        const rr = range.getBoundingClientRect();
        if (!rr.width) continue;
        const fm = g.measureText(w[0]);
        g.fillText(w[0], rr.x, rr.y + (rr.height + fm.actualBoundingBoxAscent - fm.actualBoundingBoxDescent) / 2);
      }
    }
  }
  const kids = [...el.children].map((c, i) => ({ c, i, z: parseInt(getComputedStyle(c).zIndex) || 0 }));
  kids.sort((x, y) => x.z - y.z || x.i - y.i);
  for (const k of kids) await paint(g, k.c, a, sc);
  g.restore();
}

/**
 * The page as a JPEG: `frame` (the 3D view, already rendered) under `scene` (the element it fills), then the DOM.
 * Width is capped so evidence stays small.
 */
export async function pageSnapshot(frame: CanvasImageSource | null, scene: Element | null, o: { maxWidth?: number; quality?: number; root?: Element; skip?: string[]; type?: 'image/jpeg' | 'image/png' } = {}): Promise<Blob | null> {
  const W = innerWidth, H = innerHeight;
  const k = Math.min(1.5, (o.maxWidth ?? 1400) / W);
  const c = document.createElement('canvas');
  c.width = Math.round(W * k); c.height = Math.round(H * k);
  const g = c.getContext('2d')!;
  g.scale(k, k);
  g.fillStyle = getComputedStyle(document.body).backgroundColor || '#000';
  g.fillRect(0, 0, W, H);
  const skip = new Set<Element>();
  for (const q of o.skip ?? []) for (const e of document.querySelectorAll(q)) skip.add(e);
  await paint(g, o.root ?? document.body, 1, { el: scene, frame, skip });
  return new Promise((ok) => c.toBlob(ok, o.type ?? 'image/jpeg', o.quality ?? 0.82));
}

/** Saves a page snapshot under the evidence route (vite's MXO_EVIDENCE_DIR). */
export async function saveEvidence(name: string, blob: Blob | null): Promise<boolean | string> {
  if (!blob) return 'no blob';
  try {
    const ext = blob.type === 'image/png' ? 'png' : 'jpg';
    const r = await fetch(`/__evidence/${encodeURIComponent(name.replace(/[^\w.-]/g, '_'))}.${ext}`, { method: 'POST', body: blob });
    return r.ok;
  } catch (e) { return (e as Error).message; }
}
