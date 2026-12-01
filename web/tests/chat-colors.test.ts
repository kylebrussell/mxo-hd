import { describe, expect, it } from 'vitest';
import { CHAT_CHANNEL_COLORS, STOCK_CHAT_COLORS } from '../src/ui/uia/chat-colors';

describe('chat line colours (client.dll chat colour table 0x629e2430)', () => {
  it('colours team chat with Text_Mission_Team, as the stock table slot 5 (the install has no Text_Chat_Team)', () => {
    expect(CHAT_CHANNEL_COLORS.team).toBe('Text_Mission_Team');
    expect(STOCK_CHAT_COLORS[5]).toBe('Text_Mission_Team');
  });

  it('uses the stock slot for each channel the table has (Area 0, Tell 1, Crew 2, Faction 3, Team 5, System 7)', () => {
    expect([CHAT_CHANNEL_COLORS.area, CHAT_CHANNEL_COLORS.tell, CHAT_CHANNEL_COLORS.crew, CHAT_CHANNEL_COLORS.faction, CHAT_CHANNEL_COLORS.team, CHAT_CHANNEL_COLORS.system])
      .toEqual([STOCK_CHAT_COLORS[0], STOCK_CHAT_COLORS[1], STOCK_CHAT_COLORS[2], STOCK_CHAT_COLORS[3], STOCK_CHAT_COLORS[5], STOCK_CHAT_COLORS[7]]);
  });

  it('names no colour the install lacks for a stock channel', () => {
    expect(Object.values(CHAT_CHANNEL_COLORS)).not.toContain('Text_Chat_Team');
  });
});
