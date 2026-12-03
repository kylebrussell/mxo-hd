import { describe, expect, it } from 'vitest';
import * as G from '../src/net/game';

const sized = (s: string) => [s.length + 1, 0, ...[...s].map((c) => c.charCodeAt(0)), 0];
/** A server 2e player line as ChatPackets.BuildAreaChatMessage lays it out. */
function line2e(channel: number, shout: boolean, handle: string, text: string): Uint8Array {
  const h = sized(handle), off = 36 + h.length;
  const b = [0x2e, channel, shout ? 1 : 0, 7, 0, 0, 0, 36, 0, 0, 0, off & 0xff, off >> 8, ...new Array(23).fill(0), ...h, ...sized(text)];
  return new Uint8Array(b);
}

describe('chat lines as client.dll 0x62068300 builds them', () => {
  const p = (l: Partial<G.ChatLine>, o?: G.ChatPrefixOptions) => G.chatPrefix({ kind: 'player', channel: 'area', from: 'Neo', ...l } as G.ChatLine, o);
  it('drops the pane stream\'s own channel and brackets the others', () => {
    expect(p({})).toBe('Neo: ');
    expect(p({ channel: 'team' })).toBe('[Team] Neo: ');
    expect(p({ channel: 'crew' })).toBe('[Crew] Neo: ');
    expect(p({ channel: 'faction' })).toBe('[Faction] Neo: ');
    expect(p({}, { panel: 'system' })).toBe('[Area] Neo: ');
    expect(p({ channel: 'room', room: 'zion' })).toBe('[zion] Neo: ');
  });
  it('draws tells, shouts and emotes the stock way', () => {
    expect(p({ channel: 'tell' })).toBe('Neo whispers>');
    expect(p({ channel: 'tell', from: 'to Trinity', to: 'Trinity' })).toBe('whisper to Trinity>');
    expect(p({ shout: true })).toBe('Neo shouts>: ');
    expect(p({ channel: 'emote' })).toBe('Neo ');
    expect(G.chatPrefix({ kind: 'system', channel: 'system', from: null })).toBe('');
  });
  it('uses the install strings', () => {
    const str = (id: number) => ({ 0x010003e0: 'Equipe', 0x020000b7: '<%s> ', 0x020000b8: ' - ' } as Record<number, string>)[id];
    expect(p({ channel: 'team' }, { str })).toBe('<Equipe> Neo - ');
  });
  it('reads and sends the shout byte', () => {
    expect(G.parseChatLine(line2e(0x10, true, 'SOE+MXO+Recursion+Neo', 'over here'))).toMatchObject({ channel: 'area', from: 'Neo', text: 'over here', shout: true });
    expect(G.parseChatLine(line2e(0x10, false, 'Neo', 'hi'))?.shout).toBeUndefined();
    expect([...G.chatTo(0x10, 'x', true).slice(0, 3)]).toEqual([0x28, 0x10, 0x01]);
    expect([...G.chatTo(0x10, 'x').slice(0, 3)]).toEqual([0x28, 0x10, 0x00]);
  });
});
