/**
 * Looking for team (docs/PARITY-GAPS.md #11): the team window's Seek and Find, apart from their windows
 * (./team-find-window.ts). Records and behaviour from client.dll and docs/CLIENT-ACTIONS.md "Teams, crews and factions":
 *
 *  - Seek ('MTSk', 0x620db5d0 → 0x62213360) flips the client's own seeking flag, prints "You flag yourself as looking
 *    for team." (0x600000f9) or "You are no longer flagged as looking for a team." (0x600000fa) itself, and sends
 *    80 91 <RemoveFromSeekerList> <ExtraDisciplines offset> <OrgsToWorkWith offset>. The server answers nothing. While
 *    seeking, the Seek button's text is drawn in Text_Highlighted (0x620dc700).
 *  - Find ('MTFd') opens MissionTeamFind.uia, which searches at once (0x620db1e0): your level − 5 to + 5, kept inside
 *    1..50, no faction, discipline or organisation filter. A search (0x620daba0) shows "Waiting on response from
 *    server..." (0xb2000018) and sends 80 92 <Min> <Max> <MyFactionOnly> <DesiredDisciplines offset> <Orgs offset>.
 *  - 80 93 <Members offset> then <u16 count> × 63 bytes (00, char id u32, handle[32], level, flag, best discipline u32,
 *    20 more): the rows; none shows "No matching players could be found!" (0xb2000019).
 *  - Advanced Find (MissionTeamAdvancedFind.uia, 'MTAP' at 0x620d8700): Min / Max must be 1..50 with Min ≤ Max, else
 *    the "ERROR!" (0x240000f9) box says "Valid Min and Max Levels are from 1 through 50.  Min Level must be smaller
 *    than Max Level." (0xb2000027). Best Discipline "Any" is 0x1000 and Organization "Any" is 8: both add nothing to
 *    their lists. My Faction Only is the check. The search replaces the Find window's rows and the dialog closes.
 *  - Invite ('MTIv', 0x620d9140) invites the selected row.
 * Arrays are a u16 count then the elements, at the offset given (from the record's first byte).
 */

export const TF_STR = {
  seekOn: 0x600000f9, seekOff: 0x600000fa, waiting: 0xb2000018, none: 0xb2000019,
  error: 0x240000f9, badLevels: 0xb2000027, any: 0xb2000025,
  zion: 0x010003d5, machines: 0x010003d4, merovingian: 0x010003d3,
} as const;
export const TF_FALLBACK: Record<number, string> = {
  [TF_STR.seekOn]: 'You flag yourself as looking for team.', [TF_STR.seekOff]: 'You are no longer flagged as looking for a team.',
  [TF_STR.waiting]: 'Waiting on response from server...', [TF_STR.none]: 'No matching players could be found!',
  [TF_STR.error]: 'ERROR!', [TF_STR.badLevels]: 'Valid Min and Max Levels are from 1 through 50.  Min Level must be smaller than Max Level.',
  [TF_STR.any]: 'Any', [TF_STR.zion]: 'Zion', [TF_STR.machines]: 'Machines', [TF_STR.merovingian]: 'Merovingian',
};
/** The dropdowns' "Any" values (client.dll 0x620d87ef / 0x620d8821). */
export const ANY_DISCIPLINE = 0x1000;
export const ANY_ORG = 8;
/** The Organization dropdown's choices (OrganizationID; ours: the client fills it from its own organisation list). */
export const ORG_CHOICES: readonly { org: number; str: number }[] = [
  { org: ANY_ORG, str: TF_STR.any }, { org: 1, str: TF_STR.zion }, { org: 2, str: TF_STR.machines }, { org: 3, str: TF_STR.merovingian },
];

const u16 = (v: number) => [v & 0xff, (v >>> 8) & 0xff];
const u32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];

/** 80 91: on the seekers list (remove = false) or off it. Both lists empty. */
export function seekRecord(remove: boolean): Uint8Array {
  return new Uint8Array([0x80, 0x91, remove ? 1 : 0, ...u16(7), ...u16(9), ...u16(0), ...u16(0)]);
}

export interface SeekerSearch { min: number; max: number; myFactionOnly: boolean; disciplines: number[]; orgs: number[] }
/** 80 92: the search. */
export function findRecord(s: SeekerSearch): Uint8Array {
  const disc = [...u16(s.disciplines.length), ...s.disciplines.flatMap(u32)];
  const orgs = [...u16(s.orgs.length), ...s.orgs.map((o) => o & 0xff)];
  return new Uint8Array([0x80, 0x92, s.min & 0xff, s.max & 0xff, s.myFactionOnly ? 1 : 0, ...u16(9), ...u16(9 + disc.length), ...disc, ...orgs]);
}

export interface Seeker { charId: number; handle: string; level: number; flag: number; discipline: number }
/** 80 93: the seekers found, or null when the record isn't one. */
export function parseSeekers(b: Uint8Array): Seeker[] | null {
  if (b.length < 4 || b[0] !== 0x80 || b[1] !== 0x93) return null;
  const at = b[2] | (b[3] << 8);
  if (at + 2 > b.length) return [];
  const n = b[at] | (b[at + 1] << 8);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out: Seeker[] = [];
  for (let i = 0, p = at + 2; i < n && p + 63 <= b.length; i++, p += 63) {
    let handle = '';
    for (let j = 0; j < 32 && b[p + 5 + j]; j++) handle += String.fromCharCode(b[p + 5 + j]);
    out.push({ charId: dv.getUint32(p + 1, true), handle, level: b[p + 37], flag: b[p + 38], discipline: dv.getUint32(p + 39, true) });
  }
  return out;
}

/** The Find window's own search on opening (0x620db1e0): level ± 5 inside 1..50. */
export function defaultSearch(level: number): SeekerSearch {
  const min = level - 5 > 1 ? level - 5 : 1;
  const max = level + 5 < 50 ? level + 5 : 50;
  return { min, max, myFactionOnly: false, disciplines: [], orgs: [] };
}

/** Advanced Find's check (0x620d87b6): 1 ≤ Min ≤ Max ≤ 50; then the dropdowns' "Any" add nothing. */
export function advancedSearch(min: string, max: string, myFactionOnly: boolean, discipline: number, org: number): SeekerSearch | null {
  const lo = parseInt(min, 10) || 0, hi = parseInt(max, 10) || 0; // atoi
  if (lo < 1 || hi > 50 || lo > hi) return null;
  return { min: lo, max: hi, myFactionOnly, disciplines: discipline !== ANY_DISCIPLINE ? [discipline] : [], orgs: org !== ANY_ORG ? [org] : [] };
}

export interface TeamFindDeps { send(b: Uint8Array, note: string): void; sys(text: string): void; str(id: number): string; level(): number; changed(): void }

/** Same wait as ProxyClient.next before an unanswered search is dropped. */
const PENDING_MS = 20000;

export class TeamFindModel {
  seeking = false;
  /** The last search, while its answer is awaited, and its rows (null before any answer). */
  pending = false;
  search: SeekerSearch | null = null;
  results: Seeker[] | null = null;
  selected: number | null = null;
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  readonly log: { at: number; what: string }[] = [];
  constructor(private d: TeamFindDeps) {}
  private note(what: string) { this.log.push({ at: performance.now(), what }); if (this.log.length > 100) this.log.splice(0, 50); }
  private armPending() {
    this.disarmPending();
    this.pendingTimer = setTimeout(() => {
      this.pendingTimer = null;
      if (!this.pending) return;
      this.pending = false;
      this.d.sys('The search did not finish.');
      this.d.changed();
    }, PENDING_MS);
  }
  private disarmPending() { if (this.pendingTimer) { clearTimeout(this.pendingTimer); this.pendingTimer = null; } }
  /** Drop the in-flight search (a disconnect). No system line and no record. Results stay. */
  releasePending() {
    const was = this.pending;
    this.disarmPending();
    this.pending = false;
    if (was) this.d.changed();
  }

  toggleSeek() {
    this.seeking = !this.seeking;
    this.d.sys(this.d.str(this.seeking ? TF_STR.seekOn : TF_STR.seekOff));
    this.d.send(seekRecord(!this.seeking), `80 91 seek ${this.seeking ? 'on' : 'off'}`);
    this.d.changed();
  }
  find(s: SeekerSearch = defaultSearch(this.d.level())) {
    this.search = s; this.pending = true; this.results = []; this.selected = null;
    this.armPending();
    this.note(`-> 80 92 ${s.min}..${s.max}${s.myFactionOnly ? ' faction' : ''} disc [${s.disciplines.join(',')}] orgs [${s.orgs.join(',')}]`);
    this.d.send(findRecord(s), `80 92 find ${s.min}..${s.max}`);
    this.d.changed();
  }
  select(charId: number) { if (this.results?.some((r) => r.charId === charId)) { this.selected = charId; this.d.changed(); } }
  selectedSeeker() { return this.results?.find((r) => r.charId === this.selected) ?? null; }
  onRpc(b: Uint8Array): boolean {
    const rows = parseSeekers(b);
    if (!rows) return false;
    this.disarmPending();
    this.pending = false;
    this.results = rows;
    this.note(`<- 80 93 ${rows.length} seeker(s)`);
    this.d.changed();
    return true;
  }
}
