/** Tiny DOM helpers for the HUD. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, any> = {}, ...kids: (Node | string | null | undefined | false)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k in el && typeof v !== 'string') (el as any)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const c of kids) if (c != null && c !== false) el.append(c);
  return el;
}

export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export function bar(cls: string, value: number, max: number, label?: string) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return h('div', { class: `bar ${cls}` }, h('i', { style: { width: pct + '%' } }), h('span', {}, label ?? `${value} / ${max}`));
}

/** A draggable floating pane with a title bar. */
export function pane(cls: string, title: string, onClose?: () => void) {
  const body = h('div', { class: 'body' });
  const head = h('h2', {}, h('span', {}, title), onClose ? h('span', { class: 'x', title: 'close', onclick: onClose }, '×') : null);
  const el = h('div', { class: `pane ${cls}` }, head, body);
  head.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).classList.contains('x')) return;
    const r = el.getBoundingClientRect();
    const dx = e.clientX - r.left, dy = e.clientY - r.top;
    el.style.transform = 'none'; el.style.right = 'auto'; el.style.bottom = 'auto';
    el.style.left = r.left + 'px'; el.style.top = r.top + 'px';
    const move = (m: PointerEvent) => { el.style.left = m.clientX - dx + 'px'; el.style.top = m.clientY - dy + 'px'; };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  });
  return { el, body, head };
}
