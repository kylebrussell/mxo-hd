/**
 * Cloudflare Turnstile on the sign-up form, only when mxo-config.json names a site key (hds checks the token with
 * MXO_TURNSTILE_SECRET, docs/ACCOUNTS.md). The script loads from Cloudflare the first time the form is shown.
 */

interface TurnstileApi {
  render(el: HTMLElement, o: { sitekey: string; theme?: string; action?: string; callback?: (token: string) => void; 'expired-callback'?: () => void }): string;
  getResponse(id: string): string | undefined;
  reset(id: string): void;
}

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let loading: Promise<TurnstileApi> | null = null;

function load(): Promise<TurnstileApi> {
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SCRIPT; s.async = true; s.defer = true;
    s.onload = () => { const t = (window as any).turnstile as TurnstileApi | undefined; t ? resolve(t) : reject(new Error('Turnstile did not load')); };
    s.onerror = () => { loading = null; reject(new Error("Couldn't load the bot check (challenges.cloudflare.com).")); };
    document.head.append(s);
  });
  return loading;
}

export interface BotCheck {
  /** The token for the next request ('' when the widget hasn't finished). */
  token(): string;
  /** After a request: the token is single-use. */
  reset(): void;
}

/** Renders the widget into `el`; a no-op check without a site key. */
export function mountTurnstile(el: HTMLElement, siteKey: string | undefined, onError: (m: string) => void): BotCheck {
  if (!siteKey) { el.hidden = true; return { token: () => '', reset: () => {} }; }
  let api: TurnstileApi | null = null, id: string | null = null;
  load().then((t) => { api = t; id = t.render(el, { sitekey: siteKey, theme: 'dark', action: 'signup' }); }).catch((e) => onError((e as Error).message));
  return {
    token: () => (api && id ? api.getResponse(id) ?? '' : ''),
    reset: () => { if (api && id) api.reset(id); },
  };
}
