import { describe, expect, it } from 'vitest';
import { inviteBox, sentText, teamInviteRefusal } from '../src/ui/parity/invite-boxes';

describe('invitation boxes as client.dll asks them (0x621c2da0, 0x621aa140)', () => {
  it('asks team and faction invitations with 0x0200000a under the group name', () => {
    expect(inviteBox('team', 'Neo', 'Nebuchadnezzar')).toEqual({ title: 'Mission Team', text: 'Neo has invited you to join Nebuchadnezzar.  Do you accept?' });
    expect(inviteBox('faction', 'Niobe', 'Logos')).toEqual({ title: 'Faction', text: 'Niobe has invited you to join Logos.  Do you accept?' });
  });
  it('warns about the reputation in a crew invitation, naming its organization', () => {
    const b = inviteBox('crew', 'Trinity', 'Hovercraft', 1);
    expect(b.title).toBe('Crew');
    expect(b.text).toBe('Trinity has invited you to join Hovercraft.  Do you accept?\r\nWARNING: This will reduce your reputation in all organizations except Zion below zero!');
    expect(inviteBox('crew', 'A', 'B', 2).text).toMatch(/except Machines below zero!$/);
  });
  it('uses the install strings', () => {
    const str = (id: number) => ({ 0x02000008: 'Equipe', 0x0200000a: '%s > %s ?' } as Record<number, string>)[id];
    expect(inviteBox('team', 'A', 'B', 0, str)).toEqual({ title: 'Equipe', text: 'A > B ?' });
  });
  it('refuses a team invitation locally as 0x62215a90 does, else says it was sent', () => {
    expect(teamInviteRefusal('webrunner', 'WebRunner', null)).toBe('You can not invite yourself to a mission team.');
    expect(teamInviteRefusal('neo', 'WebRunner', ['WebRunner', 'Neo'])).toBe('neo is already a member of your mission team.');
    expect(teamInviteRefusal('Seven', 'A', ['A', 'B', 'C', 'D', 'E', 'F'])).toBe('Team invitation could not be sent.  Team size is already at maximum.');
    expect(teamInviteRefusal('Neo', 'WebRunner', ['WebRunner'])).toBeNull();
    expect([sentText('team'), sentText('crew'), sentText('crewCreate'), sentText('faction')]).toEqual(['Mission Team invitation sent.', 'Crew invitation sent.', 'Crew create invitation sent.', 'Faction invitation sent.']);
  });
});

describe('pending invitations (client.dll 0x621c2b70 / 0x621c18e0 / 0x621c17c0)', () => {
  it('waits 120 s for a handle already invited, until its answer clears it', async () => {
    const { PendingInvites, inviteWaitText, teamInviteRefusal } = await import('../src/ui/parity/invite-boxes');
    const p = new PendingInvites();
    expect(p.seconds(3, 'Neo', 0)).toBe(0);
    p.add(3, 'Neo', 1000);
    expect(p.seconds(3, 'neo', 1000)).toBe(120);
    expect(p.seconds(3, 'Neo', 120_500)).toBe(1); // at least 1
    expect(p.seconds(2, 'Neo', 1000)).toBe(0); // each group its own
    expect(teamInviteRefusal('Neo', 'Me', [], undefined, p.seconds(3, 'Neo', 61_000))).toBe('You need to wait 60 seconds before inviting Neo again.');
    p.clear(3, 'NEO');
    expect(p.seconds(3, 'Neo', 2000)).toBe(0);
    p.add(3, 'Neo', 0);
    expect(p.seconds(3, 'Neo', 121_000)).toBe(0); // expired
    expect(inviteWaitText(5, 'A$&B')).toBe('You need to wait 5 seconds before inviting A$&B again.');
  });

  it('refuses a crew invitation as 0x621a9250 does: member, wait, full', async () => {
    const { crewInviteRefusal, MAX_CREW } = await import('../src/ui/parity/invite-boxes');
    expect(crewInviteRefusal('Trin', ['Me', 'trin'], 0)).toBe('Trin is already a member of your crew.');
    expect(crewInviteRefusal('Trin', ['Me'], 30)).toBe('You need to wait 30 seconds before inviting Trin again.');
    expect(crewInviteRefusal('Trin', Array.from({ length: MAX_CREW }, (_, i) => 'm' + i), 0)).toBe('Crew invitation could not be sent. Crew size is already at maximum.');
    expect(crewInviteRefusal('Trin', ['Me'], 0)).toBeNull();
  });
});
