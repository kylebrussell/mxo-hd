/**
 * `play.html?e2e=frontdoor` (docs/HOSTING.md "Front door"): a new player's path through the production front door, on
 * a dev pair whose hds runs the account API (MXO_SIGNUP_HTTP=1, reached at /api through the dev server's proxy). It checks
 * the dev controls are hidden, signs up a fresh account through the form, changes its password through the form (the API
 * then refuses the old one), logs in through the card with the new password, creates a character and reaches the world.
 */
import type { ApiResult } from './api';
import type { WebMode } from './mode';
import type { PlayDoor } from './play-door';

export interface FrontdoorHooks {
  mode: WebMode;
  door: PlayDoor;
  log(s: string): void;
  /** Logs in as the card's Log in button does (reads #user and #pass). */
  login(): Promise<{ userId: number; characters: { handle: string; charId: number }[] }>;
  /** The creation path play.ts uses (margin 0a + 0c, into the world). */
  createCharacter(c: { handle: string; first: string; last: string; background: string; trait: number }): Promise<{ charId: number; handle: string }>;
  /** The server's answer to ?sector once in the world (null when there's none). */
  askSector(): Promise<string | null>;
  spawn(): unknown;
  /** Fly mode after pressing its key (must stay off on the front door). */
  flyAfterToggle(): boolean;
  /** Hears the new account and its password once changed (?e2e=firsthour logs in again with them). */
  account?(username: string, password: string): void;
}

/** The dev panel parts a player must not see on the front door. */
export const DEV_ELEMENTS = ['pick', 'install', 'url', 'count', 'ask', 'save', 'hud', 'log'];

function visible(id: string): boolean {
  const e = document.getElementById(id);
  if (!e) return false;
  if (typeof (e as any).checkVisibility === 'function') return (e as any).checkVisibility();
  return e.offsetParent !== null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const brief = (r: ApiResult | null) => (r ? { ok: r.ok, status: r.status, error: r.error ?? null } : null);

export async function frontdoorE2e(h: FrontdoorHooks): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { pass: false };
  const user = document.getElementById('user') as HTMLInputElement, pass = document.getElementById('pass') as HTMLInputElement;

  // 1. The card, not the dev panel: no prefilled credentials, dev rows hidden, no fly mode.
  const shown = DEV_ELEMENTS.filter(visible);
  out.devHidden = { pass: h.door.active && shown.length === 0, visible: shown };
  out.prefill = { user: user.value, passEmpty: pass.value === '', pass: user.value !== 'webrunner' && pass.value === '' };
  out.fly = { afterToggle: h.flyAfterToggle(), pass: !h.flyAfterToggle() };

  // 2. Sign up through the form.
  const username = 'Fd' + Math.floor(Math.random() * 1e8).toString().padStart(8, '0');
  const first = 'fd-' + crypto.getRandomValues(new Uint32Array(2)).join('-'), second = first + '-2';
  const forms = await h.door.openAccount('signup');
  const refused = await (forms.fill('signup', { username, password: first, confirm: first + 'x', agree: true }), forms.submit('signup'));
  out.localCheck = { refused: refused === null, message: forms.message('signup'), pass: refused === null && /differ/.test(forms.message('signup')) };
  forms.fill('signup', { username, password: first, confirm: first, email: '', agree: true });
  const signup = await forms.submit('signup');
  out.signup = { username, ...brief(signup), filledLogin: user.value === username, pass: !!signup?.ok && user.value === username };
  if (!signup?.ok) { out.error = 'sign-up failed: ' + forms.message('signup'); return out; }

  // 3. Change the password through the form; the API then refuses the old one.
  forms.show('change');
  forms.fill('change', { username, current: first + 'x', password: second, confirm: second });
  const wrong = await forms.submit('change');
  forms.fill('change', { username, current: first, password: second, confirm: second });
  const changed = await forms.submit('change');
  forms.fill('change', { username, current: first, password: second + 'x', confirm: second + 'x' });
  const stale = await forms.submit('change');
  out.change = { wrongCurrent: brief(wrong), changed: brief(changed), oldAfterChange: brief(stale),
    pass: wrong?.status === 401 && !!changed?.ok && stale?.status === 401 };
  if (changed?.ok) h.account?.(username, second);
  forms.show('reset');
  forms.fill('reset', { username, token: 'AAAA-AAAA-AAAA-AAAA-AAAA-AAAA', password: second + 'y', confirm: second + 'y' });
  const badToken = await forms.submit('reset');
  out.reset = { badToken: brief(badToken), pass: badToken?.status === 401 && badToken.error === 'invalid_token' };
  h.door.closeAccount();

  // 4. Log in through the card with the new password: a fresh account has no characters.
  user.value = username; pass.value = second;
  const t0 = performance.now();
  const auth = await h.login();
  out.login = { userId: auth.userId, characters: auth.characters.length, ms: Math.round(performance.now() - t0), passCleared: pass.value === '', pass: auth.characters.length === 0 && pass.value === '' };

  // 5. Create a character and reach the world, as the creation screen does.
  const handle = 'Fd' + Math.floor(Math.random() * 1e6).toString().padStart(6, '0');
  const created = await h.createCharacter({ handle, first: 'Front', last: 'Door', background: 'Created by the mxo-web frontdoor e2e', trait: 304 });
  await sleep(500);
  const sector = await h.askSector();
  out.world = { handle: created.handle, charId: created.charId, spawn: h.spawn(), sector, cardHidden: !visible('panel'),
    pass: !!h.spawn() && /^Sector \d+\//.test(sector ?? '') && !visible('panel') };

  out.pass = ['devHidden', 'prefill', 'fly', 'localCheck', 'signup', 'change', 'reset', 'login', 'world'].every((k) => (out[k] as any)?.pass);
  h.log('frontdoor e2e: ' + (out.pass ? 'pass' : 'FAIL'));
  return out;
}
