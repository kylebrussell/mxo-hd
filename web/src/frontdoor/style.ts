/** The front door's look: the same green-on-black as the client's fatal and splash screens (src/platform). */
export const FRONTDOOR_CSS = `
.fd { color: #cfe8d0; font: 14px/1.5 Tahoma, Verdana, ui-sans-serif, sans-serif; }
.fd h1, .fd h2, .fd h3 { font-weight: normal; letter-spacing: .08em; color: #b8ffc4; }
.fd a { color: #8fe39b; }
.fd .card { border: 1px solid #2f6b3c; border-radius: 4px; background: rgba(4,14,8,.92); box-shadow: 0 0 24px rgba(0,255,80,.08); }
.fd .card > h2 { margin: 0; padding: 8px 12px; font-size: 13px; text-transform: uppercase; color: #8fe39b; background: linear-gradient(#123a1c, #0a2411); border-bottom: 1px solid #2f6b3c; }
.fd .card .body { padding: 10px 14px; }
.fd .tabs { display: flex; gap: 2px; border-bottom: 1px solid #2f6b3c; background: #07140b; flex-wrap: wrap; }
.fd .tabs button { flex: 1 1 auto; background: transparent; border: 0; border-bottom: 2px solid transparent; color: #9fc9a5; padding: 8px 10px; font: inherit; cursor: pointer; }
.fd .tabs button[aria-selected="true"] { color: #b8ffc4; border-bottom-color: #5fd679; background: rgba(40,120,60,.18); }
.fd form { display: grid; gap: 8px; padding: 12px 14px; }
.fd form[hidden] { display: none; }
.fd label { display: grid; gap: 3px; font-size: 12px; color: #9fc9a5; }
.fd label.check { display: flex; gap: 8px; align-items: flex-start; font-size: 13px; color: #cfe8d0; }
.fd input[type=text], .fd input[type=password], .fd input[type=email] { background: #06120a; color: #e6ffe9; border: 1px solid #2f6b3c; border-radius: 3px; padding: 7px 8px; font: inherit; min-width: 0; }
.fd input:focus-visible, .fd button:focus-visible, .fd a:focus-visible { outline: 2px solid #5fd679; outline-offset: 1px; }
.fd .btn { background: linear-gradient(#1d5a2b, #123a1c); color: #e6ffe9; border: 1px solid #3f8f52; border-radius: 3px; padding: 8px 14px; font: inherit; cursor: pointer; justify-self: start; }
.fd .btn:disabled { opacity: .55; cursor: default; }
.fd .btn.primary { font-size: 15px; padding: 10px 22px; }
.fd .hint { font-size: 12px; color: #8aa98e; }
.fd .msg { min-height: 1.2em; font-size: 13px; }
.fd .msg.err { color: #ffb4a8; }
.fd .msg.ok { color: #9dff9d; }
.fd .turnstile:empty { display: none; }
`;

export function injectFrontdoorStyle(): void {
  if (document.getElementById('mxo-frontdoor-css')) return;
  const st = document.createElement('style');
  st.id = 'mxo-frontdoor-css';
  st.textContent = FRONTDOOR_CSS;
  document.head.append(st);
}

/** A tiny element builder (text only: nothing here sets innerHTML from data). */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<Record<string, string | boolean>> = {}, ...kids: (Node | string | null | undefined)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k === 'text') e.textContent = String(v);
    else if (k === 'className') e.className = String(v);
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const k of kids) if (k != null) e.append(k);
  return e;
}
