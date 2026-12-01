import { describe, expect, it } from 'vitest';
import { FAC_STR, canDemote, canPromote, crewMenu, factionView, memberTree, rankCounts, type FactionCrew, type FactionLike, type Me } from '../src/ui/parity/faction-model';
import { AmountEntry } from '../src/ui/items/split';
import { fillParams } from '../src/ui/uia/render';

const crew = (crewId: number, rank: number, master = crewId * 10, online = true): FactionCrew => ({ crewId, name: `Crew${crewId}`, master, masterHandle: `Cap${crewId}`, online, rank });
const faction = (crews: FactionCrew[], master = crews[0].master): FactionLike => ({ name: 'Fac', master, money: 500, crews });
const captainOf = (c: FactionCrew): Me => ({ charId: c.master, crewId: c.crewId, captain: c.master });

describe('Faction.uia as client.dll refreshes it (0x620b0b30)', () => {
  const lead = crew(1, 1), second = crew(2, 2);
  const f = faction([lead, second]);
  it('gives a rank-one captain the leader text, Withdraw, Leave, and Recruit with a player targeted', () => {
    expect(factionView(f, captainOf(lead), true)).toMatchObject({ text: FAC_STR.welcomeLeader, rank: 1, recruit: true, leave: true, withdraw: true, deposit: true });
    expect(factionView(f, captainOf(lead), false).recruit).toBe(false);
  });
  it('gives another captain the rank text and no Withdraw', () => {
    expect(factionView(f, captainOf(second), false)).toMatchObject({ text: FAC_STR.welcomeCaptain, rank: 2, withdraw: false, leave: true });
  });
  it('gives a crew member the member text: Deposit only', () => {
    expect(factionView(f, { charId: 77, crewId: 1, captain: 10 }, true)).toMatchObject({ text: FAC_STR.welcomeMember, recruit: false, leave: false, withdraw: false, deposit: true });
  });
});

describe('FactionMembers.uia (viewfactionmembers.cpp)', () => {
  it('always lists the five rank headers, each crew under its rank, the leading crew marked', () => {
    const f = faction([crew(1, 1), crew(2, 3), crew(3, 9)]);
    const t = memberTree(f);
    expect(t.map((g) => g.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(t[0].crews).toEqual([{ crew: f.crews[0], leader: true }]);
    expect(t[2].crews.map((c) => c.crew.crewId)).toEqual([2]);
    expect(t[4].crews.map((c) => c.crew.crewId)).toEqual([3]); // over 5 sits with rank 5
    expect(rankCounts(f)).toEqual([0, 1, 0, 1, 0, 1]);
  });

  it('offers the crew menu only to a captain, on another crew of lesser rank (0x620b3620)', () => {
    const lead = crew(1, 1), a = crew(2, 2), b = crew(3, 2), c = crew(4, 3);
    const f = faction([lead, a, b, c]);
    // ranks: 1 → 1 crew, 2 → 2 crews (over-full: more than 1 << 1? no, 2 is not > 2), 3 → 1 (the lowest)
    expect(crewMenu(f, captainOf(lead), lead)).toEqual([]); // our own crew
    expect(crewMenu(f, { charId: 999, crewId: 1, captain: 10 }, a)).toEqual([]); // not a captain
    expect(crewMenu(f, captainOf(a), b)).toEqual([]); // the same rank
    expect(crewMenu(f, captainOf(lead), a)).toEqual(['remove']);
    expect(crewMenu(f, captainOf(lead), c)).toEqual(['remove', 'promote']); // rank 3 is the lowest occupied
    expect(crewMenu(f, captainOf(a), c)).toEqual(['promote']); // only a rank-1 captain removes
  });

  it('promotes from an over-full rank and demotes only from one (0x620b2070, 0x620b2160)', () => {
    const lead = crew(1, 1);
    const twos = [crew(2, 2), crew(3, 2), crew(4, 2)]; // three at rank 2: more than 1 << 1
    const f = faction([lead, ...twos, crew(5, 4)]);
    expect(canPromote(f, captainOf(lead), twos[0])).toBe(true);
    expect(canDemote(f, captainOf(lead), twos[0])).toBe(true);
    const g = faction([lead, crew(2, 2), crew(5, 4)]);
    expect(canPromote(g, captainOf(lead), g.crews[1])).toBe(false); // one at rank 2, and 4 is lower
    expect(canDemote(g, captainOf(lead), g.crews[1])).toBe(false);
    expect(canPromote(g, captainOf(lead), g.crews[2])).toBe(true); // the lowest occupied rank
    expect(canDemote(faction([lead, crew(9, 5), crew(8, 5)]), captainOf(lead), crew(9, 5))).toBe(false); // rank 5 can't go lower
    expect(canPromote(f, captainOf(lead), lead)).toBe(false); // rank 1 can't go higher
  });
});

describe('the members rows', () => {
  it('fill positional %1s / %2s as one parameter each', () => {
    expect(fillParams('%1s (%2s) - L', 'WebRunner', 'Crew')).toBe('WebRunner (Crew) - L');
    expect(fillParams('%1s  (%2s)', 'A', 'B')).toBe('A  (B)');
    expect(fillParams('Rank %i', 3)).toBe('Rank 3');
    expect(fillParams('Welcome %s. As a captain of rank %i,', 'Neo', 2)).toBe('Welcome Neo. As a captain of rank 2,');
  });
});

describe('the bank amounts (DepositWithdraw.uia)', () => {
  it('starts at the total, at most 100, and never passes the total', () => {
    const e = new AmountEntry(250);
    e.set(Math.min(250, 100));
    expect(e.amount).toBe(100);
    expect(e.up(true, true)).toBe(250);
    const small = new AmountEntry(40);
    small.set(Math.min(40, 100));
    expect(small.amount).toBe(40);
  });
});
