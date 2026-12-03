/**
 * The account forms (docs/HOSTING.md "Front door"): create an account, change a password, reset a forgotten one with a
 * token from the host. Used on the landing page (welcome.html) and in play.html's production login card.
 */
import { AccountApi, formProblem, rememberUsername, recalledUsername, PASSWORD_RULE, USERNAME_RULE, type AccountTab, type ApiResult, type FormValues } from './api';
import type { WebConfig } from './config';
import { el, injectFrontdoorStyle } from './style';
import { mountTurnstile, type BotCheck } from './turnstile';

export interface AccountForms {
  el: HTMLElement;
  readonly tab: AccountTab;
  show(tab: AccountTab): void;
  /** Sets fields by name (username, password, confirm, email, current, token, agree), as a player would type them. */
  fill(tab: AccountTab, values: FormValues): void;
  /** Submits a form as its button would; resolves with the API's answer (null when the form refused it locally). */
  submit(tab: AccountTab): Promise<ApiResult | null>;
  /** The form's message line. */
  message(tab: AccountTab): string;
}

export interface AccountFormsOptions {
  api: AccountApi;
  config: WebConfig;
  initial?: AccountTab;
  /** Where the rules are (a link next to the sign-up checkbox); default '#rules'. */
  rulesHref?: string;
  onSignedUp?(username: string): void;
}

const TITLES: Record<AccountTab, string> = { signup: 'Create account', change: 'Change password', reset: 'Forgot password' };

export function mountAccountForms(o: AccountFormsOptions): AccountForms {
  injectFrontdoorStyle();
  const root = el('div', { className: 'fd card account-forms' });
  const tabs = el('div', { className: 'tabs', role: 'tablist' });
  root.append(tabs);
  const forms = {} as Record<AccountTab, HTMLFormElement>;
  const msgs = {} as Record<AccountTab, HTMLElement>;
  const buttons = {} as Record<AccountTab, HTMLButtonElement>;
  let current: AccountTab = o.initial ?? 'signup';
  let bot: BotCheck | null = null;

  const input = (name: string, label: string, type = 'text', extra: Record<string, string | boolean> = {}) =>
    el('label', {}, label, el('input', { name, type, spellcheck: 'false', autocapitalize: 'off', ...extra }));

  const remembered = recalledUsername();
  const build: Record<AccountTab, () => (HTMLElement | null)[]> = {
    signup: () => {
      const turnstile = el('div', { className: 'turnstile' });
      bot = mountTurnstile(turnstile, o.config.turnstileSiteKey, (m) => setMsg('signup', m, false));
      return [
        input('username', 'Username', 'text', { autocomplete: 'username', maxlength: '20', required: true }),
        el('div', { className: 'hint', text: USERNAME_RULE + ' This is also your login name in the game.' }),
        input('password', 'Password', 'password', { autocomplete: 'new-password', maxlength: '64', required: true }),
        input('confirm', 'Password again', 'password', { autocomplete: 'new-password', maxlength: '64', required: true }),
        el('div', { className: 'hint', text: PASSWORD_RULE }),
        input('email', 'Email (optional, only used by the host to contact you about your account)', 'email', { autocomplete: 'email', maxlength: '254' }),
        turnstile,
        el('label', { className: 'check' }, el('input', { name: 'agree', type: 'checkbox' }),
          el('span', {}, 'I have read the ', el('a', { href: o.rulesHref ?? '#rules', text: 'rules and privacy note' }), '.')),
      ];
    },
    change: () => [
      input('username', 'Username', 'text', { autocomplete: 'username', maxlength: '20', required: true, value: remembered }),
      input('current', 'Current password', 'password', { autocomplete: 'current-password', maxlength: '64', required: true }),
      input('password', 'New password', 'password', { autocomplete: 'new-password', maxlength: '64', required: true }),
      input('confirm', 'New password again', 'password', { autocomplete: 'new-password', maxlength: '64', required: true }),
      el('div', { className: 'hint', text: PASSWORD_RULE }),
    ],
    reset: () => [
      el('div', { className: 'hint' }, 'This server sends no email. Ask the host for a reset token',
        o.config.contact ? el('span', {}, ' (', el('a', { href: o.config.contact.href, target: '_blank', rel: 'noopener', text: o.config.contact.label }), ')') : null,
        '; it works once and expires.'),
      input('username', 'Username', 'text', { autocomplete: 'username', maxlength: '20', required: true, value: remembered }),
      input('token', 'Reset token', 'text', { autocomplete: 'one-time-code', maxlength: '40', required: true, placeholder: 'XXXX-XXXX-XXXX-XXXX-XXXX-XXXX' }),
      input('password', 'New password', 'password', { autocomplete: 'new-password', maxlength: '64', required: true }),
      input('confirm', 'New password again', 'password', { autocomplete: 'new-password', maxlength: '64', required: true }),
      el('div', { className: 'hint', text: PASSWORD_RULE }),
    ],
  };

  const values = (tab: AccountTab): FormValues => {
    const f = forms[tab];
    const v = (n: string) => (f.elements.namedItem(n) as HTMLInputElement | null);
    return { username: v('username')?.value, password: v('password')?.value, confirm: v('confirm')?.value, email: v('email')?.value,
      current: v('current')?.value, token: v('token')?.value, agree: v('agree')?.checked };
  };
  const setMsg = (tab: AccountTab, text: string, ok: boolean) => {
    msgs[tab].textContent = text;
    msgs[tab].className = 'msg ' + (ok ? 'ok' : 'err');
  };

  const submit = async (tab: AccountTab): Promise<ApiResult | null> => {
    const v = values(tab);
    const problem = formProblem(tab, v);
    if (problem) { setMsg(tab, problem, false); return null; }
    buttons[tab].disabled = true;
    setMsg(tab, 'Working…', true);
    let r: ApiResult;
    try {
      if (tab === 'signup') {
        const token = bot?.token() ?? '';
        if (o.config.turnstileSiteKey && !token) { setMsg(tab, 'Please complete the bot check first.', false); return null; }
        r = await o.api.signup({ username: v.username!, password: v.password!, email: v.email, turnstileToken: token || undefined });
        bot?.reset();
      } else if (tab === 'change') {
        r = await o.api.changePassword({ username: v.username!, currentPassword: v.current!, newPassword: v.password! });
      } else {
        r = await o.api.resetPassword({ username: v.username!, token: v.token!, newPassword: v.password! });
      }
    } finally {
      buttons[tab].disabled = false;
    }
    setMsg(tab, r.message, r.ok);
    if (r.ok) {
      const name = (r.username ?? v.username ?? '').trim();
      rememberUsername(name);
      // passwords don't linger in the page after they've been used
      for (const n of ['password', 'confirm', 'current', 'token']) { const i = forms[tab].elements.namedItem(n) as HTMLInputElement | null; if (i) i.value = ''; }
      if (tab === 'signup') o.onSignedUp?.(name);
    }
    return r;
  };

  for (const tab of ['signup', 'change', 'reset'] as AccountTab[]) {
    const b = el('button', { type: 'button', role: 'tab', id: `fd-tab-${tab}`, 'aria-controls': `fd-form-${tab}`, text: TITLES[tab] });
    b.onclick = () => show(tab);
    tabs.append(b);
    const f = el('form', { id: `fd-form-${tab}`, role: 'tabpanel', 'aria-labelledby': `fd-tab-${tab}`, novalidate: true });
    f.append(...build[tab]().filter((x): x is HTMLElement => !!x));
    buttons[tab] = el('button', { type: 'submit', className: 'btn', text: TITLES[tab] });
    msgs[tab] = el('div', { className: 'msg', role: 'status', 'aria-live': 'polite' });
    f.append(buttons[tab], msgs[tab]);
    f.onsubmit = (e) => { e.preventDefault(); void submit(tab); };
    forms[tab] = f;
    root.append(f);
  }

  function show(tab: AccountTab) {
    current = tab;
    for (const t of Object.keys(forms) as AccountTab[]) {
      forms[t].hidden = t !== tab;
      tabs.querySelector<HTMLButtonElement>(`#fd-tab-${t}`)!.setAttribute('aria-selected', String(t === tab));
    }
  }
  show(current);

  return {
    el: root,
    get tab() { return current; },
    show,
    fill(tab, v) {
      const f = forms[tab];
      for (const [k, val] of Object.entries(v)) {
        const i = f.elements.namedItem(k) as HTMLInputElement | null;
        if (!i) continue;
        if (i.type === 'checkbox') i.checked = !!val; else i.value = String(val ?? '');
      }
    },
    submit,
    message: (tab) => msgs[tab].textContent ?? '',
  };
}
