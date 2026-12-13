import { describe, expect, it } from 'vitest';
import { DEV_PARAMS, buildEnv, effectiveParams, webMode } from '../src/frontdoor/mode';
import { assetSources, loadWebConfig, safeUrl, sanitizeConfig } from '../src/frontdoor/config';
import { AccountApi, formProblem, messageFor, passwordProblem, tokenProblem, usernameProblem } from '../src/frontdoor/api';
import { loginErrorText } from '../src/frontdoor/play-door';
import { privacyNote } from '../src/frontdoor/texts';

const q = (s: string) => new URLSearchParams(s);

describe('front door mode', () => {
  it('is dev in tests and every non-production build, exactly as before', () => {
    expect(buildEnv()).toBe('dev');
    expect(webMode(q('e2e=base&user=webrunner'))).toEqual({ production: false, frontdoor: false, devControls: true, devParams: true });
  });
  it('previews the front door on a dev build with ?frontdoor=1 or ?e2e=frontdoor, keeping dev parameters', () => {
    expect(webMode(q('frontdoor=1'))).toMatchObject({ frontdoor: true, devControls: false, devParams: true });
    expect(webMode(q('e2e=frontdoor'))).toMatchObject({ frontdoor: true, devControls: false, devParams: true });
    expect(webMode(q('frontdoor=0')).frontdoor).toBe(false);
  });
  it('production shows the front door and drops the dev parameters', () => {
    const m = webMode(q('frontdoor=0'), 'production');
    expect(m).toEqual({ production: true, frontdoor: true, devControls: false, devParams: false });
    const p = effectiveParams(q('e2e=base&auto&walk=slums&user=x&assets=https://evil/&hosted=h&derived=d&quality=high&proxy=wss://x/ws'), m);
    for (const k of DEV_PARAMS) expect(p.has(k)).toBe(false);
    expect(p.get('quality')).toBe('high');
    expect(p.get('proxy')).toBe('wss://x/ws'); // the WebSocket URL is the proxy lane's (play.ts), not filtered here
  });
  it('dev keeps the very same params object', () => {
    const p = q('e2e=travel');
    expect(effectiveParams(p, webMode(p))).toBe(p);
  });
});

describe('mxo-config.json', () => {
  it('uses the starter file only for the configured install and preserves its file URL', () => {
    const cfg = sanitizeConfig({ assets: { creation: '/assets/creator.json' } });
    expect(assetSources(q(''), cfg, false).creation).toBe('/assets/creator.json');
    expect(assetSources(q('assets=/other/'), cfg, true).creation).toBeUndefined();
    expect(sanitizeConfig({ assets: { creation: 'javascript:bad()' } }).assets).toBeUndefined();
  });

  it('keeps only well-formed values', () => {
    const c = sanitizeConfig({
      name: '  Example MxO ', assets: { raw: 'https://cdn.example.org/install', hosted: 'javascript:alert(1)', derived: '/derived' },
      api: 'https://api.example.org/api/', turnstileSiteKey: '0x4AAA-key_1', contact: { label: 'Discord', href: 'https://discord.gg/abc' },
      rules: ['Be kind.', 7, ''], privacy: 'not a list', downloadNote: 'About 300 MB.', proxy: 'wss://play.example.org/proxy/ws', extra: true, // proxy: the WebSocket URL is same-origin by design (src/net/proxy-url.ts)
    });
    expect(c).toEqual({
      name: 'Example MxO', assets: { raw: 'https://cdn.example.org/install/', derived: '/derived/' }, api: 'https://api.example.org/api',
      turnstileSiteKey: '0x4AAA-key_1', contact: { label: 'Discord', href: 'https://discord.gg/abc' }, rules: ['Be kind.'],
      downloadNote: 'About 300 MB.',
    });
    expect(sanitizeConfig(null)).toEqual({});
    expect(sanitizeConfig([1])).toEqual({});
    expect(sanitizeConfig({ contact: { href: 'mailto:host@example.org' } }).contact).toEqual({ label: 'host@example.org', href: 'mailto:host@example.org' });
    expect(sanitizeConfig({ turnstileSiteKey: '<script>' }).turnstileSiteKey).toBeUndefined();
  });
  it('safeUrl allows http(s) and site paths only', () => {
    expect(safeUrl('https://a.b/c')).toBe('https://a.b/c');
    expect(safeUrl('/install/')).toBe('/install/');
    expect(safeUrl('./x')).toBe('./x');
    expect(safeUrl('//evil.example/x')).toBeUndefined();
    expect(safeUrl('data:text/html,x')).toBeUndefined();
    expect(safeUrl('mailto:a@b')).toBeUndefined();
    expect(safeUrl('mailto:a@b', true)).toBe('mailto:a@b');
  });
  it('loads JSON only, and falls back to {} on anything else', async () => {
    const res = (body: string, type: string, status = 200) => async () => new Response(body, { status, headers: { 'content-type': type } });
    expect(await loadWebConfig('x', res('{"name":"Srv"}', 'application/json') as any)).toEqual({ name: 'Srv' });
    expect(await loadWebConfig('x', res('<!doctype html>', 'text/html') as any)).toEqual({}); // a dev server's SPA fallback
    expect(await loadWebConfig('x', res('{}', 'application/json', 404) as any)).toEqual({});
    expect(await loadWebConfig('x', res('{broken', 'application/json') as any)).toEqual({});
    expect(await loadWebConfig('x', (async () => { throw new Error('offline'); }) as any)).toEqual({});
  });
  it('asset sources: URL parameters in dev, then the config, then the dev server install', () => {
    const cfg = sanitizeConfig({ assets: { raw: 'https://cdn/install/', hosted: 'https://cdn/hosted/', derived: 'https://cdn/derived/' } });
    expect(assetSources(q(''), {}, true)).toEqual({ raw: '/install/', hosted: null, derived: null });
    expect(assetSources(q('assets=https://127.0.0.1:5490/install/&hosted=https://127.0.0.1:5490/hosted/'), cfg, true))
      .toEqual({ raw: 'https://127.0.0.1:5490/install/', hosted: 'https://127.0.0.1:5490/hosted/', derived: 'https://cdn/derived/' });
    expect(assetSources(q('assets=https://evil/'), cfg, false)).toEqual({ raw: 'https://cdn/install/', hosted: 'https://cdn/hosted/', derived: 'https://cdn/derived/' });
  });
});

describe('account forms', () => {
  it('mirror hds AccountRules', () => {
    expect(usernameProblem('Neo')).toBeNull();
    expect(usernameProblem('ab')).not.toBeNull();
    expect(usernameProblem('1neo')).not.toBeNull();
    expect(usernameProblem('a'.repeat(21))).not.toBeNull();
    expect(passwordProblem('long enough!', 'neo')).toBeNull();
    expect(passwordProblem('short', 'neo')).toMatch(/10-64/);
    expect(passwordProblem('Neo4567890', 'neo4567890')).toMatch(/username/);
    expect(passwordProblem('café au lait', 'neo')).toMatch(/US keyboard/);
    expect(passwordProblem('long enough!', 'neo', 'long enough?')).toMatch(/differ/);
    expect(tokenProblem('7KQ2-M9XD-AB12-CD34-EF56-GH78')).toBeNull();
    expect(tokenProblem('7kq2 m9xd ab12 cd34 ef56 gh78')).toBeNull();
    expect(tokenProblem('nope')).not.toBeNull();
  });
  it('formProblem checks each form before sending', () => {
    const ok = { username: 'Neo', password: 'long enough!', confirm: 'long enough!', agree: true };
    expect(formProblem('signup', ok)).toBeNull();
    expect(formProblem('signup', { ...ok, agree: false })).toMatch(/rules/);
    expect(formProblem('signup', { ...ok, email: 'not an email' })).toMatch(/email/);
    expect(formProblem('change', { ...ok, current: '' })).toMatch(/current/);
    expect(formProblem('change', { ...ok, current: 'old one' })).toBeNull();
    expect(formProblem('reset', { ...ok, token: 'x' })).toMatch(/token/);
    expect(formProblem('reset', { ...ok, token: 'AAAA-AAAA-AAAA-AAAA-AAAA-AAAA' })).toBeNull();
    expect(formProblem('reset', { ...ok, username: ' ' , token: 'AAAA-AAAA-AAAA-AAAA-AAAA-AAAA' })).toMatch(/username/);
  });
  it('AccountApi posts JSON to the configured base and reads the answers', async () => {
    const seen: { url: string; body: any }[] = [];
    const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => async (url: string, init: RequestInit) => {
      seen.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
    };
    const created = await new AccountApi('/api', reply(201, { ok: true, username: 'Neo' }) as any).signup({ username: ' Neo ', password: 'long enough!', email: ' ', turnstileToken: 'tok' });
    expect(created).toMatchObject({ ok: true, status: 201, username: 'Neo' });
    expect(seen.at(-1)).toEqual({ url: '/api/signup', body: { username: 'Neo', password: 'long enough!', turnstileToken: 'tok' } });
    const taken = await new AccountApi('https://api.example.org/api', reply(409, { ok: false, error: 'username_taken', message: 'x' }) as any).signup({ username: 'Neo', password: 'long enough!' });
    expect(taken).toMatchObject({ ok: false, status: 409, error: 'username_taken', message: messageFor('username_taken') });
    expect(seen.at(-1)!.url).toBe('https://api.example.org/api/signup');
    const locked = await new AccountApi('/api', reply(429, { ok: false, error: 'locked' }, { 'retry-after': '30' }) as any).changePassword({ username: 'Neo', currentPassword: 'a', newPassword: 'long enough!' });
    expect(locked).toMatchObject({ ok: false, error: 'locked', retryAfter: 30 });
    expect(seen.at(-1)).toEqual({ url: '/api/account/password', body: { username: 'Neo', currentPassword: 'a', newPassword: 'long enough!' } });
    const reset = await new AccountApi('/api', reply(200, { ok: true }) as any).resetPassword({ username: 'Neo', token: ' AAAA ', newPassword: 'long enough!' });
    expect(reset.ok).toBe(true);
    expect(seen.at(-1)!.body.token).toBe('AAAA');
    const missing = await new AccountApi('/api', (async () => new Response('<html>', { status: 404 })) as any).signup({ username: 'Neo', password: 'long enough!' });
    expect(missing).toMatchObject({ ok: false, error: 'unavailable' });
    const offline = await new AccountApi('/api', (async () => { throw new TypeError('fetch failed'); }) as any).signup({ username: 'Neo', password: 'long enough!' });
    expect(offline).toMatchObject({ ok: false, status: 0, error: 'network' });
  });
});

describe('login card', () => {
  it('turns auth statuses and connection errors into sentences', () => {
    expect(loginErrorText('Login of neo refused: status 11000002')).toMatch(/incorrect/);
    expect(loginErrorText('refused: status 11000003')).toMatch(/suspended/);
    expect(loginErrorText('refused: status 1100000f')).toMatch(/try again in a few minutes/i);
    expect(loginErrorText('proxy connection failed: wss://x/ws')).toMatch(/reach the game server/);
    expect(loginErrorText('odd thing')).toBe('Something went wrong: odd thing');
  });
  it('privacy note mentions Turnstile only when it is on, and a host note replaces it', () => {
    expect(privacyNote({}).join(' ')).not.toMatch(/Turnstile/);
    expect(privacyNote({ turnstileSiteKey: 'k' }).join(' ')).toMatch(/Turnstile/);
    expect(privacyNote({ privacy: ['Ours.'] })).toEqual(['Ours.']);
  });
});
