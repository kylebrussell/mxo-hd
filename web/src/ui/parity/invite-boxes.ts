/**
 * Invitations as client.dll 7.6005 asks them: a MessageBox.uia Yes/No (view 4) titled with the group's name and the
 * client's own question; nothing is printed in the chat.
 *  - a mission team (80 8f) or faction (6e 01) invitation (0x621c2da0, the invitation's type from vtable +0x20: 3 / 1):
 *    "%s has invited you to join %s.  Do you accept?" (0x0200000a) with the inviter and the team's / faction's name,
 *    titled by vtable +0x10: "Mission Team" (0x02000008, 0x62215a20) / "Faction" (0x0200000c, 0x621bd810); Yes / No are
 *    MTAC / MTRC and FcAC / FcRC;
 *  - a crew invitation (80 88, 0x621aa140): "%s has invited you to join %s.  Do you accept?\r\nWARNING: This will
 *    reduce your reputation in all organizations except %s below zero!" (0xc60027a1) with the inviter, the crew's name
 *    and its organization, titled "Crew" (0x02000009, 0x621a5830); Yes / No are AcAC / AcRC.
 * /autoignore and the ignore list answer No before any box (../parity/autoignore.ts).
 */
export type InviteKind = 'team' | 'faction' | 'crew';

export const INVITE_STR = { question: 0x0200000a, crewQuestion: 0xc60027a1, team: 0x02000008, crew: 0x02000009, faction: 0x0200000c } as const;
const FALLBACK: Record<number, string> = {
  [INVITE_STR.question]: '%s has invited you to join %s.  Do you accept?',
  [INVITE_STR.crewQuestion]: '%s has invited you to join %s.  Do you accept?\r\nWARNING: This will reduce your reputation in all organizations except %s below zero!',
  [INVITE_STR.team]: 'Mission Team', [INVITE_STR.crew]: 'Crew', [INVITE_STR.faction]: 'Faction',
};
/** Organization names (stringtable_client): 1 Zion 0x010003d5, 2 Machines 0x010003d4, 3 Merovingian 0x010003d3. */
export const ORG_STR: Record<number, { id: number; name: string }> = {
  1: { id: 0x010003d5, name: 'Zion' }, 2: { id: 0x010003d4, name: 'Machines' }, 3: { id: 0x010003d3, name: 'Merovingian' },
};

type Str = (id: number) => string | undefined;
const s = (id: number, str?: Str) => str?.(id) ?? FALLBACK[id] ?? '';
const fill = (t: string, args: string[]) => { let i = 0; return t.replace(/%s/g, () => args[i++] ?? ''); };

export function inviteBox(kind: InviteKind, inviter: string, group: string, org = 0, str?: Str): { title: string; text: string } {
  if (kind === 'crew') {
    const o = ORG_STR[org];
    return { title: s(INVITE_STR.crew, str), text: fill(s(INVITE_STR.crewQuestion, str), [inviter, group, o ? str?.(o.id) ?? o.name : '']) };
  }
  return { title: s(kind === 'team' ? INVITE_STR.team : INVITE_STR.faction, str), text: fill(s(INVITE_STR.question, str), [inviter, group]) };
}

/**
 * What sending an invitation prints (stringtable_client): a mission team 0xaa000020 "Mission Team invitation sent."
 * (0x62215a90), after its local refusals: yourself 0x5a000011, a member already 0x020000ab, a full team (6) 0x80000078;
 * a crew 0xaa000004 "Crew invitation sent." (0x621a9250), a new crew 0xaa000003 "Crew create invitation sent."
 * (0x621a7c80), a faction 0x0200009e "Faction invitation sent." (0x621bb8d0).
 */
export const INVITE_SENT = {
  team: { id: 0xaa000020, text: 'Mission Team invitation sent.' },
  crew: { id: 0xaa000004, text: 'Crew invitation sent.' },
  crewCreate: { id: 0xaa000003, text: 'Crew create invitation sent.' },
  faction: { id: 0x0200009e, text: 'Faction invitation sent.' },
} as const;
export const TEAM_INVITE_REFUSAL = {
  self: { id: 0x5a000011, text: 'You can not invite yourself to a mission team.' },
  member: { id: 0x020000ab, text: '%s is already a member of your mission team.' },
  full: { id: 0x80000078, text: 'Team invitation could not be sent.  Team size is already at maximum.' },
} as const;
export const MAX_TEAM = 6;
/**
 * [parity] PARITY-GAPS #34: each group manager keeps the handles it invited (map at +0x44): 0x621c2b70 stamps an
 * invitation with now + 120 s when it is sent, the server's 6f answer for that handle clears it (0x621c17c0 ->
 * 0x621c1950), and until then another invitation is refused with "You need to wait %I seconds before inviting %s
 * again." (0x02000091; 0x621c18e0 gives the seconds left, at least 1). Team (0x62215c0c), crew (0x621a931c) and
 * faction (0x621bb91a) each check their own.
 */
export const INVITE_WAIT = { id: 0x02000091, text: 'You need to wait %I seconds before inviting %s again.', ms: 120_000 } as const;
export class PendingInvites {
  private m = new Map<string, number>();
  private key = (type: number, handle: string) => `${type}:${handle.toLowerCase()}`;
  add(type: number, handle: string, now: number) { this.m.set(this.key(type, handle), now + INVITE_WAIT.ms); }
  clear(type: number, handle: string) { this.m.delete(this.key(type, handle)); }
  /** Seconds left before `handle` may be invited again (0x621c18e0), 0 when it may. */
  seconds(type: number, handle: string, now: number): number {
    const k = this.key(type, handle), until = this.m.get(k);
    if (until === undefined) return 0;
    if (until <= now) { this.m.delete(k); return 0; }
    return Math.max(1, Math.floor((until - now) / 1000));
  }
}
/** The page's pending invitations (crew 2, faction 1, team 3: the group types of 6e / 6f). */
export const pendingInvites = new PendingInvites();
export const inviteWaitText = (seconds: number, handle: string, str?: Str) => {
  const t = str?.(INVITE_WAIT.id) ?? INVITE_WAIT.text;
  return t.replace(/%I/g, () => String(seconds)).replace(/%s/g, () => handle);
};
/** 0x621a9250's crew refusals: a member already 0x02000092, the wait, a full crew (12) 0x760002a1. */
export const CREW_INVITE_REFUSAL = {
  member: { id: 0x02000092, text: '%s is already a member of your crew.' },
  full: { id: 0x760002a1, text: 'Crew invitation could not be sent. Crew size is already at maximum.' },
} as const;
export const MAX_CREW = 12;
export function crewInviteRefusal(handle: string, members: Iterable<string>, waitSeconds: number, str?: Str): string | null {
  const lc = handle.toLowerCase(), list = [...members];
  if (list.some((m) => m.toLowerCase() === lc)) return fill(str?.(CREW_INVITE_REFUSAL.member.id) ?? CREW_INVITE_REFUSAL.member.text, [handle]);
  if (waitSeconds > 0) return inviteWaitText(waitSeconds, handle, str);
  if (list.length >= MAX_CREW) return str?.(CREW_INVITE_REFUSAL.full.id) ?? CREW_INVITE_REFUSAL.full.text;
  return null;
}
export const sentText = (k: keyof typeof INVITE_SENT, str?: Str) => str?.(INVITE_SENT[k].id) ?? INVITE_SENT[k].text;
/** 0x62215a90's refusal of a team invitation before any request (yourself, a member, the wait, a full team), or null to send 80 8c. */
export function teamInviteRefusal(handle: string, self: string, members: Iterable<string> | null, str?: Str, waitSeconds = 0): string | null {
  const lc = handle.toLowerCase();
  if (self && lc === self.toLowerCase()) return str?.(TEAM_INVITE_REFUSAL.self.id) ?? TEAM_INVITE_REFUSAL.self.text;
  const list = members ? [...members] : [];
  if (list.some((m) => m.toLowerCase() === lc)) return fill(str?.(TEAM_INVITE_REFUSAL.member.id) ?? TEAM_INVITE_REFUSAL.member.text, [handle]);
  if (waitSeconds > 0) return inviteWaitText(waitSeconds, handle, str); // [parity] #34
  if (list.length >= MAX_TEAM) return str?.(TEAM_INVITE_REFUSAL.full.id) ?? TEAM_INVITE_REFUSAL.full.text;
  return null;
}
