/**
 * The /who answer (server 81 53) as client.dll 7.6005 prints it (handler 0x621763d8): one system line per player from
 * 0x625f9a50, then, when the server says there were too many, "Too many names to display ... " (0x5e000089), then
 * "Found %1I players." (0x60000083) with the number of entries.
 * A player's line (0x625f9a50) is "%s <%s> Level %I %s" (0x3e00000b: handle, faction, level, title) when the faction's
 * sized name is longer than its terminator, else "%s Level %I %s" (0x3e00000c). The title is the name of the ability
 * whose id is the entry's discipline & 0xfff (0x625f9b34, looked up by 0x621e6310), e.g. "Hacker" or "Awakened".
 */
import type { WhoPlayer } from '../../net/social';

export const WHO_STR = { withFaction: 0x3e00000b, noFaction: 0x3e00000c, tooMany: 0x5e000089, found: 0x60000083 } as const;
export const WHO_FALLBACK: Record<number, string> = {
  [WHO_STR.withFaction]: '%s <%s> Level %I %s',
  [WHO_STR.noFaction]: '%s Level %I %s',
  [WHO_STR.tooMany]: 'Too many names to display ... ',
  [WHO_STR.found]: 'Found %1I players.',
};

/** client.dll's %s / %I / %1I fields in order (an integer with thousands separators, as its formatter writes %I). */
export function fillFields(template: string, args: (string | number)[]): string {
  let i = 0;
  return template.replace(/%\d?([sI])/g, (_m, k: string) => {
    const v = args[i++];
    return k === 'I' ? Number(v ?? 0).toLocaleString('en-US') : String(v ?? '');
  });
}

/** The title ability of a /who entry. */
export const whoTitleAbility = (discipline: number) => discipline & 0xfff;

export function whoLines(
  r: { players: WhoPlayer[]; tooMany: boolean },
  title: (abilityId: number) => string,
  str?: (id: number) => string | undefined,
): string[] {
  const s = (id: number) => str?.(id) ?? WHO_FALLBACK[id];
  const out = r.players.map((p) => p.faction
    ? fillFields(s(WHO_STR.withFaction), [p.handle, p.faction, p.level, title(whoTitleAbility(p.discipline))])
    : fillFields(s(WHO_STR.noFaction), [p.handle, p.level, title(whoTitleAbility(p.discipline))]));
  if (r.tooMany) out.push(s(WHO_STR.tooMany));
  out.push(fillFields(s(WHO_STR.found), [r.players.length]));
  return out;
}
