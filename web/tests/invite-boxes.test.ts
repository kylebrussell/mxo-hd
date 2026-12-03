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
