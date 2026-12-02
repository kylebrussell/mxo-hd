import { describe, expect, it } from 'vitest';
import {
  ACTIVE_CHANNELS,
  COLOR_ROWS,
  DEFAULT_CHAT_OPTIONS,
  FONT_SIZES,
  IDLE_AFK_MS,
  LIST_RECT,
  OPTION_ROWS,
  TABS,
  allowIncomingTell,
  cleanChatOptions,
  cleanColor,
  crewStatusNotice,
  filterProfanity,
  fontSize,
  hexColor,
  isExternalImSender,
  parseColor,
  parseFilterWords,
  stickyChannelAfterSend,
} from '../src/ui/parity/chat-options';
import { parseGroupMemberOnline } from '../src/net/social';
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

describe('the eight chat option checks (client.dll 0x6206dc10)', () => {
  it('matches client.dll defaults and sanitizes persisted chatOptions', () => {
    expect(DEFAULT_CHAT_OPTIONS).toEqual({
      modal: false,
      classic: true,
      blockMatrixIms: false,
      blockExternalIms: false,
      safeChat: true,
      crewNotices: true,
      moveCancelsAfk: true,
      autoAfk: true,
    });
    expect(IDLE_AFK_MS).toBe(600_000);
    expect(cleanChatOptions({ modal: true, safeChat: false, classic: 'nope' })).toEqual({
      ...DEFAULT_CHAT_OPTIONS,
      modal: true,
      safeChat: false,
    });
    const p = sanitizePrefs({ chatOptions: { blockMatrixIms: true, autoAfk: false } });
    expect(p.chatOptions.blockMatrixIms).toBe(true);
    expect(p.chatOptions.autoAfk).toBe(false);
    expect(p.chatOptions.classic).toBe(true);
  });

  it('switches active channel on channel-prefixed sends only when Classic Chat Mode is off (0x62069726)', () => {
    // Classic ON (default): bare channel command switches, prefixed message does not.
    expect(stickyChannelAfterSend('/crew', 'area', true)).toBe('crew');
    expect(stickyChannelAfterSend('/cc hello crew', 'area', true)).toBe('area');
    expect(stickyChannelAfterSend('/team hello team', 'area', true)).toBe('area');
    // Classic OFF: prefixed channel sends switch the active channel too.
    expect(stickyChannelAfterSend('/cc hello crew', 'area', false)).toBe('crew');
    expect(stickyChannelAfterSend('/tc hello team', 'area', false)).toBe('team');
    expect(stickyChannelAfterSend('/fc hello faction', 'area', false)).toBe('faction');
    expect(stickyChannelAfterSend('/say back to area', 'crew', false)).toBe('area');
    expect(stickyChannelAfterSend('plain message', 'crew', false)).toBe('crew');
  });

  it('blocks non-buddy Matrix IMs and External IMs per client.dll 0x62253420', () => {
    const buddies = ['Morpheus', 'AIM+Trinity'];
    expect(isExternalImSender('AgentSmith')).toBe(false);
    expect(isExternalImSender('SOE+MXO+Recursion+AgentSmith')).toBe(false);
    expect(isExternalImSender('AIM+AgentSmith')).toBe(true);
    expect(isExternalImSender('SOE+EQ2+AntoniaBayle+AgentSmith')).toBe(true);
    // Default (both off): all tells allowed.
    expect(allowIncomingTell('AgentSmith', buddies, { blockMatrixIms: false, blockExternalIms: false }, 'SOE+MXO+Recursion+AgentSmith')).toBe(true);
    expect(allowIncomingTell('AgentSmith', buddies, { blockMatrixIms: false, blockExternalIms: false }, 'AIM+AgentSmith')).toBe(true);
    // blockMatrixIms ON: non-buddy in-game tell blocked; buddy allowed (case-insensitive); external unaffected.
    expect(allowIncomingTell('AgentSmith', buddies, { blockMatrixIms: true, blockExternalIms: false }, 'SOE+MXO+Recursion+AgentSmith')).toBe(false);
    expect(allowIncomingTell('morpheus', buddies, { blockMatrixIms: true, blockExternalIms: false }, 'SOE+MXO+Recursion+morpheus')).toBe(true);
    expect(allowIncomingTell('AgentSmith', buddies, { blockMatrixIms: true, blockExternalIms: false }, 'AIM+AgentSmith')).toBe(true);
    // blockExternalIms ON: non-buddy external '+' IM blocked; external buddy allowed; in-game unaffected.
    expect(allowIncomingTell('AgentSmith', buddies, { blockMatrixIms: false, blockExternalIms: true }, 'AIM+AgentSmith')).toBe(false);
    expect(allowIncomingTell('Trinity', buddies, { blockMatrixIms: false, blockExternalIms: true }, 'aim+trinity')).toBe(true);
    expect(allowIncomingTell('AgentSmith', buddies, { blockMatrixIms: false, blockExternalIms: true }, 'SOE+MXO+Recursion+AgentSmith')).toBe(true);
  });

  it('parses filterwords.txt and masks matched words with asterisks (CDirtyWordFilter 0x623cdde0)', () => {
    const words = parseFilterWords('# header comment\n\nBADWORD\n  otherword \nBADWORD\n');
    expect(words).toEqual(['BADWORD', 'OTHERWORD']);
    expect(filterProfanity('Hello badword world!', words)).toBe('Hello ******* world!');
    expect(filterProfanity('Try b4dw0rd and 0th3rword.', words)).toBe('Try ******* and *********.');
    // Whole-token match does not corrupt unrelated words containing a substring.
    expect(filterProfanity('Notbadwordhere stays intact.', words)).toBe('Notbadwordhere stays intact.');
    expect(filterProfanity('Clean text', words)).toBe('Clean text');
  });

  it('formats stock crew status notifications and parses 0x76 GroupMemberOnline', () => {
    expect(crewStatusNotice('Neo', 1)).toBe('Crew member [Neo] has come online.');
    expect(crewStatusNotice('Neo', 2)).toBe('Crew member [Neo] has gone offline.');
    expect(crewStatusNotice('Neo', 3)).toBe('Crew member [Neo] is now AFK.');
    expect(crewStatusNotice('Neo', 1, () => '[%s] logged in')).toBe('[Neo] logged in');
    // 76 <type=2> <charId=0x11223344 LE> <online=1>
    const pkt = new Uint8Array([0x76, 0x02, 0x44, 0x33, 0x22, 0x11, 0x01]);
    expect(parseGroupMemberOnline(pkt)).toEqual({ type: 2, memberId: 0x11223344, online: true });
    expect(parseGroupMemberOnline(new Uint8Array([0x76, 0x02, 1, 0, 0, 0, 0]))).toEqual({ type: 2, memberId: 1, online: false });
    expect(parseGroupMemberOnline(new Uint8Array([0x75, 0x02, 1, 0, 0, 0, 1]))).toBeNull();
  });
});
