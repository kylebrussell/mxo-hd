/**
 * [parity] PARITY-GAPS #26 `/version` (0x600000f2): client.dll's case at 0x62259a28 prints "Version: %s" (0x600000f3)
 * through 0x6215bf60, with the text of the application version:
 *  - 0x62371020 (pcgetappversion.cpp) reads the host module's VS_FIXEDFILEINFO (GetModuleHandleA(0),
 *    GetModuleFileNameA, the version resource) and writes `_snprintf(buf, 9, "%d.%d%d%d%d", HIWORD(MS) / 10,
 *    HIWORD(MS) % 10, LOWORD(MS), HIWORD(LS), LOWORD(LS))`;
 *  - 0x622a8c80 parses that back: the digits before '.' as the major number (at most 255), the digits after it into a
 *    u16 with the first digit as the ones (weights 1, 10, 100 …);
 *  - 0x622a8db0 writes "%d." and then that u16's digits, ones first, at least one.
 * So 76.0.0.5 (client.dll's own FileVersion 0x004c0000 / 0x00000005, the 7.6005 build the web plays) reads "7.6005",
 * and trailing zeros after the dot drop ("7.6000" would read "7.6").
 */
export const VERSION_STR = { version: 0x600000f3 } as const;
/** The 7.6005 client's FileVersion (client.dll's VS_FIXEDFILEINFO; the game exe carries the same build). */
export const CLIENT_FILE_VERSION = { ms: 0x004c0000, ls: 0x00000005 } as const;

/** 0x62371020's text of a FileVersion. */
export function appVersionText(ms: number, ls: number): string {
  const hiMs = (ms >>> 16) & 0xffff, loMs = ms & 0xffff, hiLs = (ls >>> 16) & 0xffff, loLs = ls & 0xffff;
  return `${Math.trunc(hiMs / 10)}.${hiMs % 10}${loMs}${hiLs}${loLs}`.slice(0, 9);
}

/** 0x622a8c80 then 0x622a8db0: the text "Version: %s" shows; null where the parser refuses (a non-digit, major > 255). */
export function versionLine(text: string): string | null {
  const dot = text.indexOf('.');
  const head = dot < 0 ? text : text.slice(0, dot), tail = dot < 0 ? '' : text.slice(dot + 1);
  if (!/^\d*$/.test(head) || !/^\d*$/.test(tail)) return null;
  let major = 0;
  for (const c of head) major = major * 10 + Number(c);
  if (major > 255) return null;
  let minor = 0, w = 1;
  for (const c of tail) { minor += Number(c) * w; w *= 10; }
  minor &= 0xffff;
  let out = `${major}.`;
  do { out += String(minor % 10); minor = Math.trunc(minor / 10); } while (minor !== 0);
  return out;
}

/** "Version: 7.6005" for the stock build. */
export function versionText(str?: (id: number) => string | undefined): string {
  const v = versionLine(appVersionText(CLIENT_FILE_VERSION.ms, CLIENT_FILE_VERSION.ls)) ?? '';
  return (str?.(VERSION_STR.version) ?? 'Version: %s').replace('%s', v);
}
