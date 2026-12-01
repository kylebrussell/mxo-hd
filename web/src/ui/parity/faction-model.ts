/**
 * The stock faction windows' rules (docs/PARITY-GAPS.md #13), from client.dll 7.6005:
 *  - Faction.uia (viewfaction.cpp, view 9; refresh 0x620b0b30). A crew captain gets the welcome text for their crew's
 *    faction rank (0x5a000007 at rank 1, else 0x5a000006 with the rank); anyone else the crew member's 0x5a000000.
 *    Recruit is enabled for a captain with a player targeted (0x620afee0), Leave for a captain, Withdraw for a rank-1
 *    captain; Deposit always. More (FMor) opens the members window (view 0xc). Leave asks 0xaa00004a first.
 *    Deposit / Withdraw open DepositWithdraw.uia (0x620b05f0 / 0x620b0560) with the amount at most 100 to start.
 *  - FactionMembers.uia (viewfactionmembers.cpp, view 0xc): the faction's name, "%I Members" (its crew count), and a
 *    tree of "Rank %i" headers (ranks 1–5, 5 and over together) holding each crew as "<captain> (<crew>)", the leading
 *    crew with " - L" (0xaa00009d / 0xaa000065). A captain's right click on another crew of lesser rank (0x620b3620)
 *    offers Remove (a rank-1 captain), Promote (0x620b2070) and Demote (0x620b2160), each asked first (0xaa0000a3–a5).
 *    Disband asks 0xaa0000ac, then "Disbanding Faction." and 77 01.
 *  - FactionStatus.uia (viewfactionstatus.cpp, view 0xd): "Faction Balance\r\n%I", Deposit / Withdraw as above, the
 *    war status and transaction lists (nothing the server sends fills them), Disband; Members / Alignment / Status tabs.
 *  - FactionAlignment.uia (viewfactionalignment.cpp, view 0xb): client.dll only loads the layout and handles its tabs;
 *    nothing fills it.
 */

export const FAC_STR = {
  faction: 0x01000051, welcomeMember: 0x5a000000, welcomeCaptain: 0x5a000006, welcomeLeader: 0x5a000007,
  members: 0x01000415, rank: 0x01000412, crewRow: 0xaa000065, leaderRow: 0xaa00009d,
  remove: 0xaa0000a1, promote: 0xaa00009f, demote: 0xaa0000a0,
  askRemove: 0xaa0000a3, askDemote: 0xaa0000a4, askPromote: 0xaa0000a5,
  askDisband: 0xaa0000ac, disbanding: 0xaa0000ad, askLeave: 0xaa00004a, leaving: 0xaa00005e,
  withdrawTitle: 0xaa0000a2, withdrawTotal: 0xaa0000a7, withdrawAmount: 0xaa0000a8,
  depositTitle: 0xaa0000a9, depositTotal: 0xaa0000aa, depositAmount: 0xaa0000ab,
  balance: 0x0100041b,
} as const;

/** English for when the install's string table lacks one (the 7.6005 texts). */
export const FAC_FALLBACK: Record<number, string> = {
  [FAC_STR.faction]: 'Faction',
  [FAC_STR.welcomeMember]: 'Welcome %s. As a crew member, you may deposit funds in the faction bank, but not withdraw.',
  [FAC_STR.welcomeCaptain]: 'Welcome %s. As a captain of rank %i, you can promote or demote crews of lesser rank, and deposit funds in the faction bank.',
  [FAC_STR.welcomeLeader]: 'Welcome %s. As a rank one captain, you can promote or demote crews of lesser rank, and deposit and withdraw funds from the faction bank.',
  [FAC_STR.members]: '%I Members', [FAC_STR.rank]: 'Rank %i', [FAC_STR.crewRow]: '%1s  (%2s)', [FAC_STR.leaderRow]: '%1s (%2s) - L',
  [FAC_STR.remove]: 'Remove', [FAC_STR.promote]: 'Promote', [FAC_STR.demote]: 'Demote',
  [FAC_STR.askRemove]: 'Are you certain you wish to remove %1s from your Faction?',
  [FAC_STR.askDemote]: 'Are you certain you wish to demote %1s?', [FAC_STR.askPromote]: 'Are you certain you wish to promote %1s?',
  [FAC_STR.askDisband]: 'Are you certain you wish to disband your Faction?', [FAC_STR.disbanding]: 'Disbanding Faction.',
  [FAC_STR.askLeave]: 'Are you certain you wish to leave your faction?', [FAC_STR.leaving]: 'Leaving Faction.',
  [FAC_STR.withdrawTitle]: 'Faction Info Bank Withdraw', [FAC_STR.withdrawTotal]: 'Info Bank balance:', [FAC_STR.withdrawAmount]: 'Amount to withdraw:',
  [FAC_STR.depositTitle]: 'Faction Info Bank Deposit', [FAC_STR.depositTotal]: 'Your Information total:', [FAC_STR.depositAmount]: 'Amount to deposit:',
  [FAC_STR.balance]: 'Faction Balance\r\n%I',
};

/** Ranks the members tree shows (client.dll clamps a crew's rank to 1..5). */
export const RANKS = [1, 2, 3, 4, 5] as const;
export const clampRank = (r: number) => (r < 1 || r > 5 ? 5 : r);
/** The bank dialogs start at the total, at most 100 (0x620b05c2 / 0x620b0658). */
export const BANK_START = 100;

export interface FactionCrew { crewId: number; name: string; master: number; masterHandle: string; online: boolean; rank: number }
export interface FactionLike { name: string; master: number; money: number; crews: FactionCrew[] }
/** Who we are: our character and our crew (its id and captain), from 80 86. */
export interface Me { charId: number; crewId: number; captain: number }

/** The leading crew: the faction master's. */
export const leaderCrew = (f: FactionLike) => f.crews.find((c) => c.master === f.master) ?? null;
export const isCaptain = (me: Me) => !!me.charId && me.captain === me.charId;
export const ownCrew = (f: FactionLike, me: Me) => f.crews.find((c) => c.crewId === me.crewId) ?? null;

/** Faction.uia's refresh (0x620b0b30): the welcome text and which buttons work. */
export function factionView(f: FactionLike, me: Me, playerTargeted: boolean) {
  const captain = isCaptain(me);
  const mine = captain ? ownCrew(f, me) : null;
  const rank = mine ? mine.rank : 0;
  const text = !captain ? FAC_STR.welcomeMember : rank === 1 ? FAC_STR.welcomeLeader : FAC_STR.welcomeCaptain;
  return { text, rank, recruit: captain && playerTargeted, leave: captain, withdraw: captain && rank === 1, deposit: true };
}

/** Crews per rank, 0..5 (0x620b1ff0). */
export function rankCounts(f: FactionLike) {
  const n = [0, 0, 0, 0, 0, 0];
  for (const c of f.crews) n[c.rank >= 5 ? 5 : Math.max(0, c.rank)]++;
  return n;
}

/** Promote is offered (0x620b2070): the crew is below rank 1 and below ours, and its rank is over-full or the lowest. */
export function canPromote(f: FactionLike, me: Me, target: FactionCrew) {
  const mine = ownCrew(f, me);
  if (!mine || target.rank <= 1 || mine.rank >= target.rank) return false;
  const n = rankCounts(f);
  let lowest = 5;
  while (lowest >= 1 && !n[lowest]) lowest--;
  if (lowest < 1) return false;
  const r = Math.min(target.rank, 5);
  return n[r] > 1 << (r - 1) || r === lowest;
}

/** Demote is offered (0x620b2160): the crew is above rank 5 and below ours, and its rank is over-full. */
export function canDemote(f: FactionLike, me: Me, target: FactionCrew) {
  const mine = ownCrew(f, me);
  if (!mine || target.rank >= 5 || mine.rank >= target.rank) return false;
  const r = Math.min(target.rank, 5);
  return rankCounts(f)[r] > 1 << (r - 1);
}

export type CrewAction = 'remove' | 'promote' | 'demote';
/** The right-click menu on a crew (0x620b3620): a captain's, on another crew of lesser rank. */
export function crewMenu(f: FactionLike, me: Me, target: FactionCrew): CrewAction[] {
  if (!isCaptain(me) || target.master === me.charId) return [];
  const mine = ownCrew(f, me);
  if (!mine || mine.rank >= target.rank) return [];
  const out: CrewAction[] = [];
  if (mine.rank === 1) out.push('remove');
  if (canPromote(f, me, target)) out.push('promote');
  if (canDemote(f, me, target)) out.push('demote');
  return out;
}

/** The members tree: the five "Rank %i" headers (always, 0x620b3255), each crew under its rank. */
export function memberTree(f: FactionLike) {
  const lead = leaderCrew(f);
  return RANKS.map((rank) => ({
    rank,
    crews: f.crews.filter((c) => clampRank(c.rank) === rank).map((c) => ({ crew: c, leader: c.crewId === lead?.crewId })),
  }));
}
