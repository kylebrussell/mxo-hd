import { describe, expect, it } from 'vitest';
import { BUDDY_IGNORED_ARGB, BUDDY_ONLINE_STATUS, BUDDY_OFFLINE_STATUS, BUDDY_STATUS_COLORS, buddyColor, compileAnnounce, teamMemberColor, tradeOtherAccept } from '../src/ui/uia/list-colors';

describe('stock list and label colours (client.dll, src/ui/uia/list-colors.ts)', () => {
  it('draws an online buddy in Player_Status_Online_Matrix (80 de sets status 4) and an offline one in Player_Status_Offline (80 df sets 7)', () => {
    expect(BUDDY_ONLINE_STATUS).toBe(4);
    expect(buddyColor(true)).toEqual({ name: 'Player_Status_Online_Matrix' });
    expect(BUDDY_OFFLINE_STATUS).toBe(7);
    expect(buddyColor(false)).toEqual({ name: 'Player_Status_Offline' });
  });

  it('maps the six buddy statuses of jump table 0x6205fb44 in colormap order', () => {
    expect([1, 2, 3, 4, 5, 6].map((s) => BUDDY_STATUS_COLORS[s])).toEqual([
      'Player_Status_Online', 'Player_Status_Idle', 'Player_Status_Away',
      'Player_Status_Online_Matrix', 'Player_Status_Idle_Matrix', 'Player_Status_Away_Matrix',
    ]);
  });

  it('draws an ignored handle in the literal 0xFFFF6060 whatever its status', () => {
    expect(BUDDY_IGNORED_ARGB).toBe(0xffff6060);
    expect(buddyColor(true, true)).toEqual({ argb: 0xffff6060 });
    expect(buddyColor(false, true)).toEqual({ argb: 0xffff6060 });
  });

  it('draws team member names in Text_Normal, dead in Char_State_Dead, in another district in Char_State_Zoned', () => {
    expect(teamMemberColor()).toBe('Text_Normal');
    expect(teamMemberColor({ dead: true, zoned: true })).toBe('Char_State_Dead');
    expect(teamMemberColor({ zoned: true })).toBe('Char_State_Zoned');
  });

  it('labels the other side of a trade Accepted (Text_Normal) or Considering (Text_Disabled) with the stock strings', () => {
    expect(tradeOtherAccept(true)).toEqual({ stringId: 0x600000b3, text: 'Accepted', color: 'Text_Normal' });
    expect(tradeOtherAccept(false)).toEqual({ stringId: 0x600000ae, text: 'Considering', color: 'Text_Disabled' });
  });

  it('announces a compile with SUCCESS or FAILED and sets no colour', () => {
    expect(compileAnnounce(true)).toEqual({ stringId: 0x5e0000af, text: 'SUCCESS' });
    expect(compileAnnounce(false)).toEqual({ stringId: 0xaa00007c, text: 'FAILED' });
    expect('color' in compileAnnounce(true)).toBe(false);
  });

  it('never names Text_Chat_Team, which the install lacks', () => {
    const all = [buddyColor(true), buddyColor(false), teamMemberColor(), tradeOtherAccept(true).color, tradeOtherAccept(false).color, ...Object.values(BUDDY_STATUS_COLORS)];
    expect(JSON.stringify(all)).not.toContain('Text_Chat_Team');
  });
});
