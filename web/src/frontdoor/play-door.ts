/**
 * play.html's production front door (docs/HOSTING.md "Front door"): with `mode.frontdoor` the dev panel becomes a login
 * card. The dev rows (proxy box, folder chooser, ?sector, ?save + DB), the debug overlay and the page log are hidden by
 * CSS (`body.mxo-door`, play.html), the credentials aren't prefilled, Enter logs in, errors read as sentences, and the
 * account forms (create, change, reset) open in place. The card hides while the player is in a world and comes back at
 * character select. Without `mode.frontdoor` this does nothing and the page is the dev panel as before.
 */
import { AccountApi, recalledUsername, type AccountTab } from './api';
import { mountAccountForms, type AccountForms } from './account-panel';
import { apiBase, type WebConfig } from './config';
import type { WebMode } from './mode';
import { el, injectFrontdoorStyle } from './style';

/** A login or connection error, as the player should read it. */
export function loginErrorText(message: string): string {
  const m = /status\s+(?:0x)?([0-9a-f]{8})/i.exec(message);
  const status = m ? parseInt(m[1], 16) : null;
  if (status === 0x11000002) return 'Your username or password is incorrect.';
  if (status === 0x11000003 || status === 0x11000007) return 'This account is suspended. Contact the host if you think that\'s a mistake.';
  if (status === 0x1100000f) return 'Login is unavailable right now, or there were too many attempts. Try again in a few minutes.';
  if (status === 0x11000005) return 'This account is already logged in.';
  if (/proxy connection failed|proxy closed the connection|websocket/i.test(message)) return 'Couldn\'t reach the game server. Check your connection and try again.';
  if (/timed? ?out|timeout/i.test(message)) return 'The game server didn\'t answer in time. Try again.';
  return 'Something went wrong: ' + message;
}

export interface PlayDoor {
  readonly active: boolean;
  /** One line under the card's title (role=status). */
  status(text: string, kind?: 'ok' | 'err' | 'info'): void;
  /** Opens the account forms over the page on `tab`. */
  openAccount(tab: AccountTab): Promise<AccountForms>;
  closeAccount(): void;
  readonly forms: AccountForms | undefined;
  /** The card hides in a world (the HUD has jack-out) and returns at character select. */
  setInWorld(inWorld: boolean): void;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

export function mountPlayDoor(o: { mode: WebMode; config: Promise<WebConfig> }): PlayDoor {
  const statusEl = $('door-status');
  const status = (text: string, kind: 'ok' | 'err' | 'info' = 'info') => {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.className = 'door-status ' + kind;
  };
  if (!o.mode.frontdoor) {
    return { active: false, status: () => {}, openAccount: () => Promise.reject(new Error('the front door is off')), closeAccount: () => {}, forms: undefined, setInWorld: () => {} };
  }
  injectFrontdoorStyle();
  document.body.classList.add('mxo-door');
  const user = $<HTMLInputElement>('user'), pass = $<HTMLInputElement>('pass');
  if (user) { user.value = recalledUsername(); user.placeholder = 'username'; }
  if (pass) { pass.value = ''; pass.placeholder = 'password'; }
  // Enter in either field logs in, as in the launcher
  for (const i of [user, pass]) i?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('login')?.click(); } });
  o.config.then((c) => {
    const t = $('door-title');
    if (t && c.name) t.textContent = c.name;
    if (c.name) document.title = c.name;
  }).catch(() => {});

  let overlay: HTMLElement | null = null;
  let forms: AccountForms | undefined;
  const closeAccount = () => { overlay?.remove(); overlay = null; forms = undefined; };
  const openAccount = async (tab: AccountTab): Promise<AccountForms> => {
    const config = await o.config;
    if (!overlay || !forms) {
      overlay = el('div', { className: 'fd door-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Account' });
      const close = el('button', { type: 'button', className: 'btn door-close', text: 'Back to login' });
      close.onclick = closeAccount;
      overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAccount(); });
      forms = mountAccountForms({ api: new AccountApi(apiBase(config)), config, initial: tab, rulesHref: 'welcome.html#rules',
        onSignedUp: (name) => { if (user) user.value = name; status(`Account ${name} created. Enter your password to log in.`, 'ok'); } });
      overlay.append(forms.el, close);
      document.body.append(overlay);
    }
    forms.show(tab);
    return forms;
  };
  for (const [id, tab] of [['door-signup', 'signup'], ['door-change', 'change'], ['door-reset', 'reset']] as const) {
    $(id)?.addEventListener('click', (e) => { e.preventDefault(); void openAccount(tab); });
  }

  return {
    active: true,
    status,
    openAccount,
    closeAccount,
    get forms() { return forms; },
    setInWorld: (inWorld) => { document.body.classList.toggle('mxo-inworld', inWorld); if (inWorld) closeAccount(); },
  };
}
