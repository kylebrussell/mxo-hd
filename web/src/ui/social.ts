/**
 * Server traffic for the HUD widgets added in the UI-polish stage (mxo-hd is the read-only reference):
 *  - buddy list: client 80 d6 / 80 da, server 80 d7 / 80 de / 80 df / 80 db (BuddylistHandler.cs, SocialPackets.cs);
 *  - latency: the 81 4d echo (ClientActionsHandler.cs returns the client's u32 unchanged);
 *  - experience: the level thresholds (world/Structures/PlayerProgression.cs, client.dll's rule).
 * Handles on the wire carry `SOE+MXO+<world>+<handle>`; the HUD shows the bare handle.
 */
import { sized, readSized } from '../net/game';

const cat = (...parts: (Uint8Array | number[])[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const bare = (h: string) => h.replace(/^SOE\+MXO\+[^+]*\+/i, '');

// ---------------------------------------------------------------- buddy list

/** Client 80 d6 (add) / 80 da (remove): `80 xx 04 00 <sized "SOE+MXO+<world>+handle">`. */
export function buddyAddRecord(handle: string, world = 'Recursion'): Uint8Array { return cat([0x80, 0xd6, 0x04, 0x00], sized(`SOE+MXO+${world}+${handle}`)); }
export function buddyRemoveRecord(handle: string, world = 'Recursion'): Uint8Array { return cat([0x80, 0xda, 0x04, 0x00], sized(`SOE+MXO+${world}+${handle}`)); }

/** Status bytes of 80 d7 (SocialPackets.cs): listed online / offline, added, no such handle. */
export const BUDDY_STATUS = { online: 0x3b, offline: 0x3c, added: 0x84, notFound: 0x41 } as const;

export type BuddyEvent =
  | { kind: 'status'; handle: string; status: number; code: number }
  | { kind: 'online'; handle: string; quiet: boolean }
  | { kind: 'offline'; handle: string }
  | { kind: 'removed'; handle: string; code: number };

/**
 * Server buddy records; the handle is a sized string at the offset in bytes 2–3:
 *   80 d7 08 00 <status u32> <sized>   status (listed online/offline, added, refused); `status` is its low byte
 *   80 de 05 00 <quiet u8> <sized>     came online (client.dll 0x6217a546 passes byte 4 as "no line")
 *   80 df 04 00 <sized>                went offline
 *   80 db 08 00 <status u32> <sized>   removed (or refused)
 * What the client does with them: ./parity/buddy-list.ts.
 */
export function parseBuddy(b: Uint8Array): BuddyEvent | null {
  if (b.length < 6 || b[0] !== 0x80) return null;
  const at = b[2] | (b[3] << 8);
  const s = readSized(b, at);
  if (!s) return null;
  const handle = bare(s.text);
  const code = b.length >= 8 ? (b[4] | (b[5] << 8) | (b[6] << 16) | (b[7] << 24)) >>> 0 : 0;
  switch (b[1]) {
    case 0xd7: return { kind: 'status', handle, status: b[4], code };
    case 0xde: return { kind: 'online', handle, quiet: at > 4 && b[4] !== 0 };
    case 0xdf: return { kind: 'offline', handle };
    case 0xdb: return { kind: 'removed', handle, code };
    default: return null;
  }
}

// ---------------------------------------------------------------- latency

/** Client 81 4d <u32>: the server echoes it back unchanged (ClientActionsHandler.cs). */
export function pingRecord(token: number): Uint8Array {
  return new Uint8Array([0x81, 0x4d, token & 0xff, (token >>> 8) & 0xff, (token >>> 16) & 0xff, (token >>> 24) & 0xff]);
}
export function parsePing(b: Uint8Array): number | null {
  if (b.length < 6 || b[0] !== 0x81 || b[1] !== 0x4d) return null;
  return (b[2] | (b[3] << 8) | (b[4] << 16) | (b[5] << 24)) >>> 0;
}

// ---------------------------------------------------------------- experience

export const MAX_LEVEL = 50;
/** Total experience needed for level L: 5·(L−1)·Σ_{k<L} (k < 10 ? 100k² : 1000k) (PlayerProgression.cs). */
export function expForLevel(level: number): number {
  const L = Math.max(1, Math.min(MAX_LEVEL, Math.floor(level)));
  let sum = 0;
  for (let k = 1; k < L; k++) sum += k < 10 ? 100 * k * k : 1000 * k;
  return 5 * (L - 1) * sum;
}
/** Progress through the current level (0..1; 1 at the level cap), from total experience and the level. */
export function levelProgress(exp: number, level: number): number {
  if (level >= MAX_LEVEL) return 1;
  const a = expForLevel(level), b = expForLevel(level + 1);
  return b > a ? Math.max(0, Math.min(1, (exp - a) / (b - a))) : 0;
}
