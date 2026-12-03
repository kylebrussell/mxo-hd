/**
 * The account API of hds (hds/accounts/SignupHost.cs, docs/ACCOUNTS.md): sign-up, password change, password reset with a
 * host-issued token. The rules below mirror hds's AccountRules so a form can say what's wrong before a round trip; the
 * server checks again and has the last word.
 */

export const USERNAME_MIN = 3, USERNAME_MAX = 20, PASSWORD_MIN = 10, PASSWORD_MAX = 64, EMAIL_MAX = 254;
const USERNAME = new RegExp(`^[A-Za-z][A-Za-z0-9_]{${USERNAME_MIN - 1},${USERNAME_MAX - 1}}$`);
const EMAIL = /^[^@\s]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export const USERNAME_RULE = `${USERNAME_MIN}-${USERNAME_MAX} letters, digits or underscores, starting with a letter.`;
export const PASSWORD_RULE = `${PASSWORD_MIN}-${PASSWORD_MAX} characters: letters, digits, spaces and symbols on a US keyboard (the game's launcher can only send those). Not your username.`;

export function usernameProblem(name: string): string | null {
  return USERNAME.test(name.trim()) ? null : `Usernames are ${USERNAME_RULE}`;
}

/** What's wrong with a new password (null when it's fine), for `username`. */
export function passwordProblem(password: string, username: string, confirm?: string): string | null {
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) return `Passwords are ${PASSWORD_MIN}-${PASSWORD_MAX} characters long.`;
  for (let i = 0; i < password.length; i++) {
    const c = password.charCodeAt(i);
    if (c < 0x20 || c > 0x7e) return 'Use only letters, digits, spaces and the symbols on a US keyboard (no accents or emoji): the game can only send those.';
  }
  if (password.toLowerCase() === username.trim().toLowerCase()) return 'Your password must not be your username.';
  if (confirm !== undefined && confirm !== password) return 'The two passwords differ.';
  return null;
}

export function emailProblem(email: string): string | null {
  const e = email.trim();
  return !e || (e.length <= EMAIL_MAX && EMAIL.test(e)) ? null : "That email address doesn't look right.";
}

/** A reset token as the host prints it: 24 Crockford base32 characters, dashes and spaces optional. */
export function tokenProblem(token: string): string | null {
  const t = token.replace(/[\s-]/g, '');
  return /^[0-9A-Za-z]{24}$/.test(t) ? null : 'A reset token is 24 letters and digits (six groups of four), as the host gave it to you.';
}

export interface ApiResult { ok: boolean; status: number; error?: string; message: string; username?: string; retryAfter?: number }

/** The player-facing text for each error code the API sends (its own message is used for anything else). */
const MESSAGES: Record<string, string> = {
  username_taken: 'That username is taken. Try another.',
  invalid_username: `Usernames are ${USERNAME_RULE}`,
  invalid_password: `Passwords are ${PASSWORD_MIN}-${PASSWORD_MAX} printable characters and must not match the username.`,
  invalid_email: "That email address isn't valid.",
  verification_failed: 'The bot check failed. Please try again.',
  bad_credentials: 'Your username or password is incorrect.',
  invalid_token: "That reset token isn't valid for this account, or it has expired or been used. Ask the host for a new one.",
  account_unavailable: 'This account is suspended.',
  locked: 'Too many wrong passwords. Wait a few minutes and try again.',
  rate_limited: 'Too many attempts from your connection. Wait a few minutes and try again.',
  unavailable: 'Accounts are unavailable right now. Try again later.',
  bad_request: 'The request was refused. Reload the page and try again.',
};

export function messageFor(error: string | undefined, fallback?: string): string {
  return (error && MESSAGES[error]) || fallback || 'Something went wrong. Try again later.';
}

async function post(fetchFn: typeof fetch, base: string, path: string, body: unknown, ok: string): Promise<ApiResult> {
  let r: Response;
  try {
    r = await fetchFn(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body), credentials: 'omit', cache: 'no-store' });
  } catch {
    return { ok: false, status: 0, error: 'network', message: "Couldn't reach the account server. Check your connection and try again." };
  }
  let json: any = null;
  try { json = await r.json(); } catch { /* not JSON: a proxy's error page */ }
  if (r.ok && json?.ok !== false) return { ok: true, status: r.status, message: ok, username: typeof json?.username === 'string' ? json.username : undefined };
  const error = typeof json?.error === 'string' ? json.error : r.status === 404 ? 'unavailable' : undefined;
  const retry = Number(r.headers.get('retry-after'));
  return { ok: false, status: r.status, error, message: messageFor(error, typeof json?.message === 'string' ? json.message : undefined), retryAfter: Number.isFinite(retry) && retry > 0 ? retry : undefined };
}

export class AccountApi {
  constructor(readonly base = '/api', private readonly fetchFn: typeof fetch = (...a) => fetch(...a)) {}

  signup(o: { username: string; password: string; email?: string; turnstileToken?: string }): Promise<ApiResult> {
    const body: Record<string, string> = { username: o.username.trim(), password: o.password };
    if (o.email?.trim()) body.email = o.email.trim();
    if (o.turnstileToken) body.turnstileToken = o.turnstileToken;
    return post(this.fetchFn, this.base, '/signup', body, 'Account created. You can log in now.');
  }

  changePassword(o: { username: string; currentPassword: string; newPassword: string }): Promise<ApiResult> {
    return post(this.fetchFn, this.base, '/account/password', { username: o.username.trim(), currentPassword: o.currentPassword, newPassword: o.newPassword },
      'Password changed. Use the new one next time you log in.');
  }

  resetPassword(o: { username: string; token: string; newPassword: string }): Promise<ApiResult> {
    return post(this.fetchFn, this.base, '/account/reset', { username: o.username.trim(), token: o.token.trim(), newPassword: o.newPassword },
      'Password reset. You can log in with the new one now.');
  }
}

/** The username a sign-up hands to the login form (sessionStorage, this tab only; never the password). */
const HANDOFF = 'mxo.frontdoor.user';
export function rememberUsername(name: string): void { try { sessionStorage.setItem(HANDOFF, name); } catch { /* private mode */ } }
export function recalledUsername(): string { try { return sessionStorage.getItem(HANDOFF) ?? ''; } catch { return ''; } }

export type AccountTab = 'signup' | 'change' | 'reset';
export interface FormValues { username?: string; password?: string; confirm?: string; email?: string; current?: string; token?: string; agree?: boolean }

/** The first thing wrong with a form before it's sent (null when it can go). */
export function formProblem(tab: AccountTab, v: FormValues, needsAgreement = true): string | null {
  const user = v.username ?? '';
  if (tab === 'signup') {
    return usernameProblem(user) ?? passwordProblem(v.password ?? '', user, v.confirm ?? '') ?? emailProblem(v.email ?? '')
      ?? (needsAgreement && !v.agree ? 'Please read and accept the rules first.' : null);
  }
  if (!user.trim()) return 'Enter your username.';
  if (tab === 'change' && !(v.current ?? '')) return 'Enter your current password.';
  if (tab === 'reset') { const t = tokenProblem(v.token ?? ''); if (t) return t; }
  return passwordProblem(v.password ?? '', user, v.confirm ?? '');
}
