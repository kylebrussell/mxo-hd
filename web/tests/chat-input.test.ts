import { describe, expect, it } from 'vitest';
import { liveChatInput, chatPrompt, tellLine, type LiveChannel } from '../src/ui/parity/chat-input';

const all = () => true;
const none = (c: LiveChannel) => c === 'area' || c === 'tell';

describe('chat input live words (client.dll 0x62069840 / 0x620690f0)', () => {
  it('waits for the delimiter after the word', () => {
    expect(liveChatInput('/t', 'area', all).kind).toBe('none');
    expect(liveChatInput('/tc', 'area', all).kind).toBe('none');
    expect(liveChatInput('/team ', 'area', all).kind).toBe('none'); // not one of the six words
    expect(liveChatInput('hello /tc ', 'area', all).kind).toBe('none');
  });

  it('a tell waits for the handle and the delimiter after it', () => {
    expect(liveChatInput('/t ', 'area', all).kind).toBe('none');
    expect(liveChatInput('/t Neo', 'area', all).kind).toBe('none');
    expect(liveChatInput('/t Neo ', 'area', all)).toEqual({ kind: 'switch', text: '', state: { channel: 'tell', tellTo: 'Neo' } });
    expect(liveChatInput('/tell  Trinity  hi there', 'area', all)).toEqual({ kind: 'switch', text: ' hi there', state: { channel: 'tell', tellTo: 'Trinity' } });
    expect(liveChatInput('/T Neo hello', 'team', all)).toEqual({ kind: 'switch', text: 'hello', state: { channel: 'tell', tellTo: 'Neo' } });
  });

  it('switches this line to a channel you can use and strips the word', () => {
    expect(liveChatInput('/tc ', 'area', all)).toEqual({ kind: 'switch', text: '', state: { channel: 'team', tellTo: null } });
    expect(liveChatInput('/cc hi', 'area', all)).toEqual({ kind: 'switch', text: 'hi', state: { channel: 'crew', tellTo: null } });
    expect(liveChatInput('/fc ', 'area', all)).toEqual({ kind: 'switch', text: '', state: { channel: 'faction', tellTo: null } });
    expect(liveChatInput('/s ', 'team', all)).toEqual({ kind: 'switch', text: '', state: { channel: 'area', tellTo: null } });
  });

  it('the active channel\'s own word is only removed', () => {
    expect(liveChatInput('/s hi', 'area', all)).toEqual({ kind: 'switch', text: 'hi', state: { channel: null, tellTo: null } });
    expect(liveChatInput('/tc ', 'team', all)).toEqual({ kind: 'switch', text: '', state: { channel: null, tellTo: null } });
  });

  it('refuses channels you are not in with the stock lines', () => {
    const str = (id: number) => ({ 0xaa000117: 'You are not in a Crew.' } as Record<number, string>)[id];
    expect(liveChatInput('/cc ', 'area', none, str)).toEqual({ kind: 'refused', text: '', refusal: 'You are not in a Crew.' });
    expect(liveChatInput('/fc x', 'area', none)).toEqual({ kind: 'refused', text: 'x', refusal: 'You are not in a Faction.' });
    expect(liveChatInput('/tc ', 'area', none)).toEqual({ kind: 'refused', text: '', refusal: 'You are not on a Mission Team.' });
    expect(liveChatInput('/t Neo ', 'area', none).kind).toBe('switch');
  });
});

describe('prompt and tell line', () => {
  it('formats "Tell %s>" and "<Channel>>"', () => {
    expect(chatPrompt('Area', null)).toBe('Area>');
    expect(chatPrompt('Tell', 'Neo')).toBe('Tell Neo>');
    expect(chatPrompt('Tell', 'Neo', (id) => (id === 0xaa000112 ? 'Tell %s>' : undefined))).toBe('Tell Neo>');
  });
  it('sends "/t %s %s" and nothing for an empty line', () => {
    expect(tellLine('Neo', 'hi there')).toBe('/t Neo hi there');
    expect(tellLine('Neo', '')).toBeNull();
    // a replacer function: '$&' and '%s' in what was typed are sent as typed
    expect(tellLine('Neo', 'costs $& or %s')).toBe('/t Neo costs $& or %s');
    expect(chatPrompt('Tell', 'A$&B')).toBe('Tell A$&B>');
  });
});
