/**
 * The host's runtime settings (docs/HOSTING.md "Front door"): an optional `mxo-config.json` next to the pages, read by the
 * landing page and play.html. Nothing in it is secret (it's served to every browser). A missing or broken file means the
 * defaults below, which are what the dev server uses, so dev and QA need no file at all.
 *
 *   {
 *     "name": "Example Matrix Online server",
 *     "assets": { "raw": "https://cdn.example.org/install/", "hosted": "https://cdn.example.org/hosted/",
 *                 "derived": "https://cdn.example.org/derived/" },
 *     "api": "/api",
 *     "turnstileSiteKey": "0x4AAAAAAA...",
 *     "contact": { "label": "Discord", "href": "https://discord.gg/..." },
 *     "rules": ["Be decent to other players.", "..."],
 *     "privacy": ["..."],
 *     "downloadNote": "The first visit downloads about 300 MB of game data; later visits use the browser cache."
 *   }
 */

export interface WebConfig {
  /** The server's public name, shown on the landing page and the login card. */
  name?: string;
  /** Where the game data comes from (docs/PERF.md "Hosted load"): the raw install, its browser layout, prebuilt data. */
  assets?: { raw?: string; hosted?: string; derived?: string; creation?: string };
  /** Base URL of the account API (hds SignupHost: /signup, /account/password, /account/reset). Default `/api`. */
  api?: string;
  /** Cloudflare Turnstile site key; when set, the sign-up form shows the widget and sends its token. */
  turnstileSiteKey?: string;
  /** Where players reach the host (password resets, takedown requests, reports). */
  contact?: { label: string; href: string };
  /** House rules, one paragraph each (plain text). */
  rules?: string[];
  /** The privacy note, one paragraph each (plain text); a default describing what hds stores is used otherwise. */
  privacy?: string[];
  /** A line about the download size, shown next to the browser check. */
  downloadNote?: string;
}

const text = (v: unknown, max = 2000): string | undefined =>
  typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : undefined;
const paragraphs = (v: unknown): string[] | undefined => {
  if (!Array.isArray(v)) return undefined;
  const out = v.map((p) => text(p)).filter((p): p is string => !!p).slice(0, 40);
  return out.length ? out : undefined;
};
/** An http(s) URL, or a path on this site ('/x', './x'); anything else (javascript:, data:) is dropped. */
export function safeUrl(v: unknown, allowMailto = false): string | undefined {
  const s = text(v, 1000);
  if (!s) return undefined;
  if (/^\.{0,2}\//.test(s) && !s.startsWith('//')) return s;
  if (/^https?:\/\/[^\s]+$/i.test(s)) return s;
  if (allowMailto && /^mailto:[^\s]+$/i.test(s)) return s;
  return undefined;
}
/** A directory URL ends with '/', as HttpRangeFS and HostedFS expect. */
const dir = (v: unknown): string | undefined => { const u = safeUrl(v); return u && (u.endsWith('/') ? u : u + '/'); };

/** Keeps only well-formed values (the file is hand-edited by hosts). */
export function sanitizeConfig(raw: unknown): WebConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const r = raw as Record<string, any>;
  const out: WebConfig = {};
  const name = text(r.name, 120); if (name) out.name = name;
  if (r.assets && typeof r.assets === 'object') {
    const a = { raw: dir(r.assets.raw), hosted: dir(r.assets.hosted), derived: dir(r.assets.derived), creation: safeUrl(r.assets.creation) };
    if (a.raw || a.hosted || a.derived || a.creation) out.assets = Object.fromEntries(Object.entries(a).filter(([, v]) => v)) as WebConfig['assets'];
  }
  const api = safeUrl(r.api); if (api) out.api = api.replace(/\/+$/, '');
  const key = text(r.turnstileSiteKey, 200); if (key && /^[\w-]+$/.test(key)) out.turnstileSiteKey = key;
  if (r.contact && typeof r.contact === 'object') {
    const href = safeUrl(r.contact.href, true), label = text(r.contact.label, 80);
    if (href) out.contact = { label: label ?? href.replace(/^mailto:/i, ''), href };
  }
  const rules = paragraphs(r.rules); if (rules) out.rules = rules;
  const privacy = paragraphs(r.privacy); if (privacy) out.privacy = privacy;
  const note = text(r.downloadNote, 400); if (note) out.downloadNote = note;
  return out;
}

/** Reads mxo-config.json beside the page; {} when there's none or it doesn't parse. */
export async function loadWebConfig(url = 'mxo-config.json', fetchFn: typeof fetch = fetch): Promise<WebConfig> {
  try {
    const r = await fetchFn(url, { headers: { Accept: 'application/json' }, cache: 'no-cache' });
    // a dev server's SPA fallback answers unknown paths with index.html: only JSON counts
    if (!r.ok || !/json/i.test(r.headers.get('content-type') ?? '')) return {};
    return sanitizeConfig(await r.json());
  } catch {
    return {};
  }
}

/** The account API's base URL (no trailing slash). */
export const apiBase = (c: WebConfig): string => c.api ?? '/api';

export interface AssetSources {
  /** The raw install, read by byte ranges (HttpRangeFS), and the fallback for a missing hosted file. */
  raw: string;
  /** The install's browser layout (HostedFS, tools/host-install.ts), or null. */
  hosted: string | null;
  /** Prebuilt derived data (tools/prebuild.ts), or null. */
  derived: string | null;
  /** Optional starter catalog file built by tools/prebuild-creation.ts for this install. */
  creation?: string;
}

/**
 * Where play.html loads game data from. URL parameters (`?assets=`, `&hosted=`, `&derived=`) win when the page honours dev
 * parameters, then mxo-config.json, then the dev server's `/install/` route with no hosted layout, as before.
 */
export function assetSources(params: URLSearchParams, config: WebConfig, devParams: boolean): AssetSources {
  const p = (k: string) => (devParams ? params.get(k) : null);
  return {
    raw: p('assets') ?? config.assets?.raw ?? '/install/',
    hosted: p('hosted') ?? config.assets?.hosted ?? null,
    derived: p('derived') ?? config.assets?.derived ?? null,
    ...(!p('assets') && !p('hosted') && config.assets?.creation ? { creation: config.assets.creation } : {}),
  };
}
