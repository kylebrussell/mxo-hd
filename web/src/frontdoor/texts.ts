/**
 * The front door's default words. A host replaces the rules and the privacy note in mxo-config.json ("rules",
 * "privacy"); the defaults describe what hds actually stores (docs/ACCOUNTS.md) and are a starting point, not legal advice.
 */
import type { WebConfig } from './config';

export const ABOUT = [
  'The Matrix Online ran from 2005 to 2009. This is a fan-run, non-commercial revival: the server is mxo-hd, an open-source emulator, and the client runs in your browser, drawing the original game\'s data with WebGPU.',
  'It is not affiliated with or endorsed by Warner Bros., Sony Online Entertainment or Monolith Productions. Expect rough edges: some systems are still being rebuilt.',
];

export const DEFAULT_RULES = [
  'Be decent to other players: no harassment, hate speech, threats or spam.',
  'No cheating: no modified clients, bots, scripts or exploits. If you find a bug, report it to the host instead of using it.',
  'One person per account. Don\'t share accounts, and don\'t sell accounts, characters or items.',
  'The host may suspend accounts that break these rules.',
];

export function privacyNote(c: WebConfig): string[] {
  if (c.privacy) return c.privacy;
  const out = [
    'What the server stores: your username, a salted hash of your password (never the password itself), your email address if you give one, and your characters and game progress.',
    'The server sees your IP address while you use it and uses it to limit abuse (failed logins, sign-up floods); it may appear in the host\'s logs. Nothing is sold or shared.',
    'This site sets no cookies and uses no analytics. Your browser keeps downloaded game data and your settings in its own storage on your device; clear the site\'s data to remove them.',
  ];
  if (c.turnstileSiteKey) out.push('Sign-up uses Cloudflare Turnstile to keep bots out; Cloudflare\'s privacy policy covers that check.');
  out.push('To have your account deleted, or to ask what is stored about you, contact the host.');
  return out;
}

/** Browsers known to run the client (src/platform/fallback.ts has the per-browser advice). */
export const SUPPORTED_BROWSERS = [
  'Chrome or Edge 113 or later on Windows, macOS or ChromeOS (and other Chromium browsers)',
  'Chrome on a recent Android phone or tablet',
  'Safari 26 or later on macOS and iOS',
  'Firefox 141 or later on Windows',
];
