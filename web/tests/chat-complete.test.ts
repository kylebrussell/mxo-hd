import { describe, expect, it } from 'vitest';
import { COMMAND_IDS, TabCompleter, commandWords, completionsFor } from '../src/ui/parity/chat-complete';

const STR: Record<number, string> = { 0x60000062: '/assist', 0x3a00000a: '/dance', 0x3a00000b: '/dance1', 0x600000c4: '/duel', 0x44000004: '/Radio', 0x2e000003: '/t', 0x2e000004: '/tell', 0x600000b8: '/tc' };
const words = commandWords((id) => STR[id]);

describe('the command table (client.dll 0x62254020)', () => {
  it('holds 116 ids and keys them lowercased in code-unit order', () => {
    expect(COMMAND_IDS.length).toBe(116);
    expect(new Set(COMMAND_IDS).size).toBe(116);
    expect(words).toEqual(['/assist', '/dance', '/dance1', '/duel', '/radio', '/t', '/tc', '/tell']);
  });
  it('matches by lowercased prefix; an empty input matches every word (0x6225b1c0)', () => {
    expect(completionsFor('/T', words)).toEqual(['/t', '/tc', '/tell']);
    expect(completionsFor('', words)).toEqual(words);
    expect(completionsFor('hi', words)).toEqual([]);
  });
});

describe('Tab (client.dll 0x62067b00)', () => {
  it('takes the first match, then cycles; Shift goes back and wraps', () => {
    const t = new TabCompleter(() => words);
    expect(t.tab('/d', false)).toBe('/dance');
    expect(t.tab('/dance', false)).toBe('/dance1');
    expect(t.tab('/dance1', false)).toBe('/duel');
    expect(t.tab('/duel', false)).toBe('/dance');
    expect(t.tab('/dance', true)).toBe('/duel');
    expect(t.tab('/duel', true)).toBe('/dance1');
  });
  it('a first Shift+Tab still takes the first; typing starts a new list; no match changes nothing', () => {
    const t = new TabCompleter(() => words);
    expect(t.tab('/t', true)).toBe('/t');
    t.reset();
    expect(t.tab('/te', false)).toBe('/tell');
    t.reset();
    expect(t.tab('hello', false)).toBeNull();
    expect(t.tab('hello', false)).toBeNull();
  });
});
