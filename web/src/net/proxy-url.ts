/**
 * Where the browser opens its game WebSocket (proxy/, docs/HOSTING.md). The login (user and password) travels on it, so a
 * hosted page never lets the URL choose: it is the page's own origin, over TLS, at /proxy/ws. Only a page served from
 * this machine (vite dev or preview, the QA pairs, the e2e runner) keeps the dev overrides: ?proxy= and the URL box.
 */

export interface PageLocation { protocol: string; host: string; hostname: string }

/** A development page: loopback, or a *.localhost name (RFC 6761). Everything else is a hosted page. */
export function isDevHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127(\.\d{1,3}){3}$/.test(h);
}

/** The hosted (production) game socket: same origin, wss. */
export function productionProxyUrl(loc: PageLocation): string {
  return `wss://${loc.host}/proxy/ws`;
}

/** The default on a dev page: same origin, ws on http (vite proxies /proxy to the local proxy), wss on https. */
export function devProxyUrl(loc: PageLocation): string {
  return `${loc.protocol === 'https:' ? 'wss' : 'ws'}://${loc.host}/proxy/ws`;
}

/**
 * The URL to connect to. Production: always {@link productionProxyUrl}, whatever ?proxy= or the box say. Dev: the box
 * (when it has a value), else ?proxy=, else the same-origin default.
 */
export function resolveProxyUrl(loc: PageLocation, params: URLSearchParams, box?: string | null): string {
  if (!isDevHost(loc.hostname)) return productionProxyUrl(loc);
  const typed = box?.trim();
  if (typed) return typed;
  return params.get('proxy') ?? devProxyUrl(loc);
}

/** The proxy's HTTP base for its dev-only routes (/dev/rsi, /dev/log): the socket URL without /ws, on http(s). */
export function proxyHttpBase(wsUrl: string): string {
  return wsUrl.replace(/^ws/, 'http').replace(/\/ws$/, '');
}
