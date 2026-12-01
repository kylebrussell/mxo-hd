import { describe, expect, it } from 'vitest';
import { ACTIVE_CHANNELS, COLOR_ROWS, FONT_SIZES, LIST_RECT, OPTION_ROWS, TABS, cleanColor, fontSize, hexColor, parseColor } from '../src/ui/parity/chat-options';
import { sanitizePrefs } from '../src/ui/prefs';

describe('Chat_Options.uia as client.dll fills it (viewchatoptions.cpp)', () => {
  it('lists every chat channel but Admin under Colors, with its colormap entry', () => {
    expect(COLOR_ROWS.map((c) => c.name)).toEqual(['Area', 'Tell', 'Crew', 'Faction', 'Faction Broadcast', 'Team', 'System']);
    expect(COLOR_ROWS.find((c) => c.name === 'Team')!.style).toBe('Text_Mission_Team');
    expect(COLOR_ROWS.find((c) => c.name === 'Tell')!.style).toBe('Text_Chat_Directed_Matrix');
  });
  it('has the eight option checks in order and the four font sizes', () => {
    expect(OPTION_ROWS.map((o) => o.name)).toEqual(['Modal Chat Mode', 'Classic Chat Mode', 'Block unknown Matrix IMs', 'Block unknown External IMs', 'Safe Chat', 'Display Crew Notifications', 'Moving cancels AFK mode', 'Automatically set AFK when idling']);
    expect(FONT_SIZES.map((f) => [f.font, f.px])).toEqual([[1, 9], [0, 10], [2, 12], [3, 13]]);
    expect(fontSize(3).px).toBe(13);
    expect(fontSize(42).px).toBe(10);
    expect(ACTIVE_CHANNELS.map((c) => c.channel)).toEqual(['area', 'team', 'crew', 'faction']);
  });
  it("brings each tab's list to the streams list's place", () => {
    for (const t of Object.values(TABS)) {
      const r = LIST_RECT[t.list];
      expect([r.x + t.dx, r.y + t.dy]).toEqual([52, 125]);
    }
  });
});

describe('colours', () => {
  it('reads and writes the swatch colours', () => {
    expect(parseColor('#ff8000')).toEqual([255, 128, 0]);
    expect(parseColor('#f80')).toEqual([255, 136, 0]);
    expect(parseColor('rgb(1, 2, 3)')).toEqual([1, 2, 3]);
    expect(parseColor('red')).toBeNull();
    expect(hexColor([255, 128, 0])).toBe('#ff8000');
    expect(hexColor([300, -4, 15.6])).toBe('#ff0010');
    expect(cleanColor('#ABCDEF')).toBe('#abcdef');
    expect(cleanColor('#abc')).toBeUndefined();
  });
  it('keeps only valid saved chat colours, font and channel', () => {
    const p = sanitizePrefs({ chatColors: { Text_Chat_Area: '#FF0000', 'bad key': '#00ff00', Text_Chat_Crew: 'blue' }, chatFont: 3, chatChannel: 'crew' });
    expect(p.chatColors).toEqual({ Text_Chat_Area: '#ff0000' });
    expect(p.chatFont).toBe(3);
    expect(p.chatChannel).toBe('crew');
    const d = sanitizePrefs({ chatFont: 7, chatChannel: 'tell' });
    expect([d.chatFont, d.chatChannel, d.chatColors]).toEqual([0, 'area', {}]);
  });
});
